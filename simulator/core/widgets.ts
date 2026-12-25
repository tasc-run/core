// SPDX-License-Identifier: MPL-2.0
import type { DevicePort } from './peripherals.ts';
import { eventQueries, widgetEvents, type RowDatabase } from './query.ts';
import { featureMask } from '../../firmware/drivers/device.ts';
import { isProtectedDevice } from './protected.ts';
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
  blocked(action: string): boolean;
  press(action: string): { value: string; caption: string };
};

type WidgetStore = Pick<Storage, 'getItem' | 'setItem'> | RowDatabase;

export async function openWidgets(bytes: ArrayBuffer, pin: string, enabled: () => number, storage?: WidgetStore, port?: DevicePort): Promise<WidgetApp> {
  if (bytes.byteLength < 96 || bytes.byteLength > 65624) throw Error('Invalid UI package length');
  const body = bytes.slice(0, -32);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
  const trailer = new Uint8Array(bytes, body.byteLength);
  if (digest.some((v, i) => trailer[i] !== v) ||
      Array.from(digest, v => v.toString(16).padStart(2, '0')).join('') !== pin) throw Error('Unrecognized release');
  const header = new DataView(body);
  const required = header.getUint32(48, true), optional = header.getUint32(52, true);
  if (header.getUint32(0) !== 0x54415343 || header.getUint8(4) !== 1 || header.getUint8(5) !== 2 ||
      ![1, 3].includes(header.getUint8(6)) || header.getUint32(8, true) !== body.byteLength - 56 ||
      (required & 9) !== 9 || (required & optional))
    throw Error('Invalid UI package header');
  const protectedBit = featureMask(['storage.protected']);
  const available = () => isProtectedDevice(storage) ? enabled() : enabled() & ~protectedBit;
  const check = () => { if (required & ~available()) throw Error('Required service unavailable'); };
  check();
  const queries = eventQueries((): Guest => wasm);
  const { instance } = await WebAssembly.instantiate(body.slice(56), {
    tasc: { device: (service: number, field: number, value: number) =>
      port?.call(required | optional, available(), service, field, value) ?? 0, query: queries.query, page: queries.page, feature(bit: number) { return +(!!bit && !(bit & (bit - 1)) && !!(bit & available() & (required | optional))); } },
  });
  const wasm = instance.exports as unknown as Guest;
  wasm._initialize?.();
  const memory = () => new Uint8Array(wasm.memory.buffer);
  function region(offset: number, size: number) {
    if (offset < 0 || offset + size > memory().length) throw Error('Invalid app buffer');
    return memory().subarray(offset, offset + size);
  }
  const clip = wasm.tasc_clipboard ? region(wasm.tasc_clipboard(), 32) : undefined;
  const id = text(new Uint8Array(body), 16, 31);
  if (!/^[a-z][a-z0-9-]*$/.test(id)) throw Error('Invalid app ID');
  const key = 'tasc.app.' + id + '.data.v1';
  const writable = !!(header.getUint8(6) & 2);
  if (id === 'secure-note' && (!(required & protectedBit) || !writable ||
      !Object.values(secureNoteReleases).some(release => release.pin === pin)))
    throw Error('Secure Note requires a reviewed protected release');
  const database = storage && !('getItem' in storage) ? storage : undefined;
  if (database && (id !== database.owner || !Object.values(releases[database.owner]).some(release => release.pin === pin)))
    throw Error('This package cannot access this cartridge database');
  queries.open(writable, key, storage && 'getItem' in storage ? storage : undefined, database);
  function confirmPersistence() {
    if ((required & protectedBit) && writable && !queries.persistent) throw Error('Protected storage unavailable');
  }
  confirmPersistence();
  const step = widgetEvents(wasm, queries, (offset, limit) => text(memory(), offset, limit));
  let current = step(0);
  function dispatch(event: number, value = 0) {
    check();
    database?.check();
    port?.begin(event === 7 && value === 83);
    let valid = false;
    try {
      const next = step(event, value);
      confirmPersistence();
      current = next;
      valid = true;
    } finally { port?.end(valid); }
  }
  const pointer = wasm.tasc_ui() >>> 0;
  const descriptor = memory().slice(pointer, pointer + 144);
  const layout = readLayout(descriptor);
  const view = () => ({ ...current });
  const blocked = (action: string) => !!database?.readOnly && id === 'contacts' && ['N', 'E', 'D'].includes(action);
  return {
    ...layout, descriptor, view, blocked,
    get persistent() { return queries.persistent; },
    press(action: string) {
      if (!layout.buttons.some(b => b.action === action)) throw Error('Unknown action');
      if (blocked(action)) throw Error('Read-only cartridge.');
      dispatch(7, action.charCodeAt(0));
      // Each Contacts search step inspects at most four occupied slots.
      // Keep the host bound even if a package returns a stalled cursor.
      for (let i = 0; i < 16 && id === 'contacts' && current.caption === 'Searching / OK'; i++) {
        dispatch(historyEvents.newer);
      }
      return view();
    },
    history(action: HistoryAction) {
      if (!wasm.tasc_data || !Object.hasOwn(historyEvents, action)) throw Error('History unavailable');
      if (database?.readOnly && action === 'erase-history') throw Error('Read-only cartridge.');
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
      if (!clip) throw Error('Clipboard unavailable');
      const value = id === 'calculator' ? input.trim() : input;
      if (id === 'calculator' && !/^[+-]?(?:\d{1,8}(?:[.,]\d{0,6})?|[.,]\d{1,6})$/.test(value))
        throw Error('Paste a number with up to 8 whole and 6 decimal digits.');
      if (!/^[ -~]{1,31}$/.test(value)) throw Error('Use 1–31 printable ASCII characters.');
      clip.fill(0);
      try {
        clip.set(new TextEncoder().encode(value));
        dispatch(13);
        return view();
      } finally { clip.fill(0); }
    },
  };
}

export const ledgerReleases = {
  rust: { url: '../ledger.tasc', pin: 'a5df72ef007bb7cd2ff76d569288722b4d55a1a93032f95f670a59aeeed8d845' },
  go: { url: '../ledger-go.tasc', pin: 'db9d85c9a6819f030a76e29f71394b36248bb0637c38e26fde8c335555106165' },
} as const;

export const contactsReleases = {
  rust: { url: '../contacts.tasc', pin: 'a5ba8130c1acebf583c6060c1baed701d253955cf91a0b4626bf5bdb6e7b4b75' },
  go: { url: '../contacts-go.tasc', pin: '318250ce67abeecbf5b9c69566fa7944f8c9edd9fa6f2bc5bed71b7e9dd0504a' },
} as const;
export const secureNoteReleases = {
  rust: { url: '../secure-note.tasc', pin: '7ea19401e80ea0d2cb681e6d58f4122faaef4f146e4edb3b3864ab7cb56170a6' },
  go: { url: '../secure-note-go.tasc', pin: '76fd60f25d4075adf7d94916dc084f2949fc566e72b2bdf4e5cb110353dd623d' },
} as const;
export const releases = { calculator: calculatorReleases, ledger: ledgerReleases, contacts: contactsReleases,
  'secure-note': secureNoteReleases,
  'pack': {
    rust: { url: '../pack.tasc', pin: 'cbf5a43d594a17a8ad0ec368db3a1169a7960071b75769ef869633044ca9a33d' },
    go: { url: '../pack-go.tasc', pin: '46185b89ad91f39a4eed1fd16f94d3fede2aeb1b77bc6f7d959baf2c43b22564' },
  },
  'units': {
    rust: { url: '../units.tasc', pin: 'af34accd4a81ed9cfeb30ce4418728d3c93f107acb9ecc9911a16090ef9ef2e3' },
    go: { url: '../units-go.tasc', pin: 'd3a2d936008e0a0b37a73ff75d873dd9b0b108b0bc4e3125f97f6b9be42446fd' },
  },
  'trail': {
    rust: { url: '../trail.tasc', pin: 'fabe180039318aae096a959b19723987c39f3ddde7d21357684dc169fc4e9805' },
    go: { url: '../trail-go.tasc', pin: 'a4b9c2da5d3a934f44c1d515146fa691bda938ecbea765426ee0c90c6e1496fa' },
  },
  'mesh': {
    rust: { url: '../mesh.tasc', pin: '3a27f181a2742a0574e8df8632f12b99312989551f373ac936e71588e7343667' },
    go: { url: '../mesh-go.tasc', pin: 'f58ac2a65a488a218988b28525be12617d0d00a267d20f5c105b04340a34923d' },
  },
  'find-me': {
    rust: { url: '../find-me.tasc', pin: '60046a7afe709b2db2f8a409fc06357cc556d300135672b1bc94c8bb7f454f7f' },
  },
} as const;
export type WidgetName = keyof typeof releases;
export function isWidgetName(name: unknown): name is WidgetName {
  return typeof name === 'string' && Object.hasOwn(releases, name);
}

export function loadCalculator(language: keyof typeof calculatorReleases, enabled = () => 15) {
  return loadWidget('calculator', language, enabled);
}

export async function loadWidget(name: WidgetName, language: keyof typeof calculatorReleases, enabled: () => number,
  storage?: WidgetStore | null, port?: DevicePort) {
  const versions = releases[name];
  const {url, pin} = language === 'go' && 'go' in versions ? versions.go : versions.rust;
  const response = await fetch(new URL(url, import.meta.url));
  if (!response.ok) throw Error('Cannot load ' + name);
  if (storage === undefined && name !== 'secure-note') {
    try { storage = window.localStorage; } catch { /* Memory-only when storage is disabled. */ }
  }
  return openWidgets(await response.arrayBuffer(), pin, enabled, storage ?? undefined, port);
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
