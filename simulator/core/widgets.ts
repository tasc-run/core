// SPDX-License-Identifier: MPL-2.0
import { eventQueries } from './query.ts';
import { createUI } from '../wasm/ui.ts';
import { layoutFor } from '../caret.ts';

// Only reviewed, content-pinned releases run on the browser's main thread.
export const calculatorReleases = {
  rust: { url: '../calculator.tasc', pin: 'becb262e36ae1a01056e12679fd1c0127140d6207a21473d1c3f87c337aaf3c0' },
  go: { url: '../calculator-go.tasc', pin: '931d78ecda8ce42002b41dc7f756c962efad26753f4ed5a5d322bc10b4284365' },
} as const;
type Guest = {
  memory: WebAssembly.Memory;
  _initialize?(): void;
  tasc_ui(): number;
  tasc_data?(): number;
  tasc_clipboard?(): number;
  tasc_event(event: number, value: number, state: number): number;
  tasc_view(state: number, field: number): number;
};

function text(bytes: Uint8Array, offset: number, limit: number, padded = false) {
  const part = bytes.subarray(offset, offset + limit + 1);
  const end = part.indexOf(0);
  if (offset < 0 || end < 0 || (padded && part.subarray(end).some(Boolean)) ||
      part.subarray(0, end).some(c => c < 32 || c > 126)) throw Error('Invalid Tasc UI text');
  return String.fromCharCode(...part.subarray(0, end));
}

export function readLayout(bytes: Uint8Array) {
  const columns = bytes[4], count = bytes[5];
  if (bytes.length !== 144 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'TUI1' ||
      columns < 1 || columns > 4 || !count || count > columns * 5 || count % columns || bytes[6] || bytes[7])
    throw Error('Invalid Tasc UI grid');
  const title = text(bytes, 8, 15, true);
  if (!title) throw Error('Missing app title');
  const actions = new Set<number>();
  const buttons = Array.from({ length: count }, (_, i) => {
    const offset = 24 + 6 * i, code = bytes[offset], primary = bytes[offset + 1];
    const label = text(bytes, offset + 2, 3, true);
    if (!label || primary > 1 || code < 33 || code > 126 || actions.has(code)) throw Error('Invalid Tasc UI button');
    actions.add(code);
    return { label, action: String.fromCharCode(code), primary: !!primary };
  });
  return { title, columns, buttons };
}

type Layout = ReturnType<typeof readLayout>;
const historyEvents = { older: 8, newer: 9, recall: 10, 'erase-history': 11 };
export type HistoryAction = keyof typeof historyEvents;
export type WidgetApp = Layout & {
  descriptor: Uint8Array;
  readonly persistent: boolean;
  history(action: HistoryAction): ReturnType<WidgetApp['view']>;
  copy(): string;
  paste(input: string): ReturnType<WidgetApp['view']>;
  view(): { value: string; caption: string };
  press(action: string): { value: string; caption: string };
};

export async function openWidgets(bytes: ArrayBuffer, pin: string, enabled: () => number, storage?: Pick<Storage, 'getItem' | 'setItem'>): Promise<WidgetApp> {
  if (bytes.byteLength < 96 || bytes.byteLength > 65624) throw Error('Invalid UI package length');
  const body = bytes.slice(0, -32);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
  const trailer = new Uint8Array(bytes, body.byteLength);
  if (digest.some((v, i) => trailer[i] !== v) ||
      Array.from(digest, v => v.toString(16).padStart(2, '0')).join('') !== pin) throw Error('Unrecognized release');
  const header = new DataView(body);
  const required = header.getUint32(48, true), optional = header.getUint32(52, true);
  if (header.getUint32(0) !== 0x54415343 || header.getUint8(4) !== 1 || header.getUint8(5) !== 2 ||
      header.getUint32(8, true) !== body.byteLength - 56 || (required & 9) !== 9 || (required & optional))
    throw Error('Invalid UI package header');
  const check = () => { if (required & ~enabled()) throw Error('Required service unavailable'); };
  check();
  const queries = eventQueries((): Guest => wasm);
  const { instance } = await WebAssembly.instantiate(body.slice(56), {
    tasc: { query: queries.query, feature(bit: number) { return +(!!bit && !(bit & (bit - 1)) && !!(bit & enabled() & (required | optional))); } },
  });
  const wasm = instance.exports as unknown as Guest;
  wasm._initialize?.();
  const memory = () => new Uint8Array(wasm.memory.buffer);
  function region(offset: number, size: number) {
    if (offset < 0 || offset + size > memory().length) throw Error('Invalid app buffer');
    return memory().subarray(offset, offset + size);
  }
  const data = wasm.tasc_data ? region(wasm.tasc_data(), 512) : undefined;
  const clip = wasm.tasc_clipboard ? region(wasm.tasc_clipboard(), 32) : undefined;
  const id = text(new Uint8Array(body), 16, 31);
  if (!/^[a-z][a-z0-9-]*$/.test(id)) throw Error('Invalid app ID');
  const key = 'tasc.app.' + id + '.data.v1';
  let saved: string | null = null;
  let persistent = !!storage && !!data && !!(header.getUint8(6) & 2);
  if (persistent && data) {
    try {
      saved = storage!.getItem(key);
      if (saved !== null) {
        const bytes = Uint8Array.from(atob(saved), c => c.charCodeAt(0));
        if (bytes.length !== data.length) throw Error('Invalid app data');
        data.set(bytes);
      }
    } catch { persistent = false; }
  }
  queries.beginEvent();
  let state = wasm.tasc_event(0, 0, 0);
  function dispatch(event: number, value = 0) {
    check();
    queries.beginEvent();
    state = wasm.tasc_event(event, value, state);
    if (!persistent || !data || !storage) return;
    try {
      const current = btoa(String.fromCharCode(...data));
      if (current === saved || (!saved && !data.some(Boolean))) return;
      if (storage.getItem(key) !== saved) throw Error('History changed in another tab');
      storage.setItem(key, current);
      saved = current;
    } catch { persistent = false; }
  }
  const pointer = wasm.tasc_ui() >>> 0;
  const descriptor = memory().slice(pointer, pointer + 144);
  const layout = readLayout(descriptor);
  function field(index: number, limit: number) {
    const offset = wasm.tasc_view(state, index) >>> 0;
    return text(memory(), offset, limit);
  }
  const view = () => ({ value: field(3, 16), caption: field(4, 20) });
  return {
    ...layout, descriptor, view,
    get persistent() { return persistent; },
    press(action: string) {
      if (!layout.buttons.some(b => b.action === action)) throw Error('Unknown action');
      dispatch(7, action.charCodeAt(0));
      return view();
    },
    history(action: HistoryAction) {
      if (!data || !Object.hasOwn(historyEvents, action)) throw Error('History unavailable');
      dispatch(historyEvents[action]);
      return view();
    },
    copy() {
      if (!clip) throw Error('Clipboard unavailable');
      clip.fill(0);
      try {
        dispatch(12);
        const result = text(clip, 0, 31);
        if (!result) throw Error('Nothing to copy');
        return result;
      } finally { clip.fill(0); }
    },
    paste(input: string) {
      const number = input.trim();
      if (!clip || !/^[+-]?(?:\d{1,8}(?:[.,]\d{0,6})?|[.,]\d{1,6})$/.test(number)) throw Error('Paste a number with up to 8 whole and 6 decimal digits.');
      clip.fill(0);
      try {
        clip.set(new TextEncoder().encode(number));
        dispatch(13);
        return view();
      } finally { clip.fill(0); }
    },
  };
}

export async function loadCalculator(language: keyof typeof calculatorReleases, enabled = () => 15) {
  const {url, pin} = calculatorReleases[language];
  const response = await fetch(new URL(url, import.meta.url));
  if (!response.ok) throw Error('Cannot load Calculator');
  let storage: Storage | undefined;
  try { storage = window.localStorage; } catch { /* Memory-only when storage is disabled. */ }
  return openWidgets(await response.arrayBuffer(), pin, enabled, storage);
}

export function hitTest(app: Layout, size: number, x: number, y: number) {
  const top = layoutFor(size).header + 52;
  if (!(x >= 10 && x < 230 && y >= top && y < 314)) return -1;
  const rows = app.buttons.length / app.columns;
  const index = (distance: number, count: number, length: number) =>
    Math.ceil((Math.floor(distance) + 1) * count / length) - 1;
  return index(y - top, rows, 314 - top) * app.columns + index(x - 10, app.columns, 220);
}

export function moveFocus(app: Layout, index: number, direction: string) {
  const cols = app.columns, count = app.buttons.length;
  if (direction === 'up' || direction === 'down')
    return (index + (direction === 'up' ? -cols : cols) + count) % count;
  return index - index % cols + (index + (direction === 'left' ? -1 : 1) + cols) % cols;
}

export async function createDevicePreview(canvas: HTMLCanvasElement) {
  const response = await fetch(new URL('../wasm/ui.wasm', import.meta.url));
  if (!response.ok) throw Error('Cannot load device renderer');
  const render = await createUI(await response.arrayBuffer());
  const ctx = canvas.getContext('2d')!;
  canvas.width = 240;
  canvas.height = 320;
  const image = ctx.createImageData(240, 320);
  return (app: WidgetApp, size: number, focus: number, dark: boolean) => {
    const {value, caption} = app.view();
    const pixels = render.widgets(app.descriptor, value, caption, focus, size);
    const ink = [48, 54, 56, 255], paper = [247, 246, 239, 255];
    let offset = 0;
    for (const byte of pixels) for (let mask = 128; mask; mask >>= 1) {
      image.data.set(!!(byte & mask) !== dark ? ink : paper, offset);
      offset += 4;
    }
    ctx.putImageData(image, 0, 0);
  };
}
