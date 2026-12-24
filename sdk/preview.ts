// SPDX-License-Identifier: MPL-2.0
// Local development only. Load the developer's current build, never an uploaded file.
import { eventQueries } from '../simulator/core/query.ts';

type Guest = {
  memory: WebAssembly.Memory;
  _initialize?(): void;
  tasc_ui(): number;
  tasc_event(event: number, value: number, state: number): number;
  tasc_view(state: number, field: number): number;
};
type Build = { id: string; revision: number; enabled: number; digest: string; error: string };
const status = document.querySelector<HTMLElement>('#status')!;
const grid = document.querySelector<HTMLElement>('[role=group]')!;
let digest = '';

function text(bytes: Uint8Array) {
  const end = bytes.indexOf(0);
  if (end < 0 || bytes.subarray(0, end).some(c => c < 32 || c > 126)) throw Error('Invalid guest text');
  return String.fromCharCode(...bytes.subarray(0, end));
}

async function start(build: Build) {
  const response = await fetch('/' + build.digest + '.wasm');
  if (!response.ok) throw Error('Waiting for the current build…');
  const queries = eventQueries((): Guest => guest);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {
    tasc: { query: queries.query, feature: (bit: number) => +(!!bit && !(bit & (bit - 1)) && !!(bit & build.enabled)) },
  });
  const guest = instance.exports as unknown as Guest;
  guest._initialize?.();
  queries.beginEvent();
  let state = guest.tasc_event(0, 0, 0);
  const bytes = new Uint8Array(guest.memory.buffer, guest.tasc_ui(), 144).slice();
  const columns = bytes[4], count = bytes[5];
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== 'TUI1' ||
    columns < 1 || columns > 4 || !count || count > 5 * columns || count % columns)
    throw Error('Invalid Tasc UI descriptor');
  function field(index: number, max: number) {
    const ptr = guest.tasc_view(state, index) >>> 0;
    return text(new Uint8Array(guest.memory.buffer).subarray(ptr, ptr + max + 1));
  }
  function draw() {
    document.querySelector('#value')!.textContent = field(3, 16);
    document.querySelector('#caption')!.textContent = field(4, 20);
  }
  const buttons = Array.from({ length: count }, (_, i) => {
    const offset = 24 + i * 6;
    const button = document.createElement('button');
    button.dataset.key = String.fromCharCode(bytes[offset]);
    button.textContent = text(bytes.subarray(offset + 2, offset + 6));
    button.classList.toggle('primary', bytes[offset + 1] === 1);
    button.onclick = () => {
      queries.beginEvent();
      state = guest.tasc_event(7, bytes[offset], state);
      draw();
    };
    return button;
  });
  document.querySelector('h1')!.textContent = text(bytes.subarray(8, 24));
  grid.dataset.columns = String(columns);
  grid.replaceChildren(...buttons);
  draw();
  document.querySelector('article')!.hidden = false;
  buttons[0].focus({ preventScroll: true });
  const delta = new Map([['ArrowUp', -columns], ['ArrowDown', columns], ['ArrowLeft', -1], ['ArrowRight', 1]]);
  const aliases = new Map([['Backspace', 'B'], ['Delete', 'C'], [',', '.']]);
  document.onkeydown = event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing || event.repeat) return;
    const index = buttons.findIndex(button => button === document.activeElement);
    const step = delta.get(event.key);
    const key = buttons.some(b => b.dataset.key === event.key) ? event.key : aliases.get(event.key) ?? event.key;
    const target = buttons.find(b => b.dataset.key === key) ?? buttons.find(b => b.dataset.key === key.toUpperCase());
    if (step) {
      const row = index - index % columns;
      const next = event.key === 'ArrowLeft' || event.key === 'ArrowRight'
        ? row + (index + step + columns) % columns : (index + step + count) % count;
      buttons[index < 0 ? 0 : next].focus();
    } else if (target) { target.focus(); target.click(); }
    else return;
    event.preventDefault();
  };
}

async function refresh() {
  try {
    const build: Build = await (await fetch('/build.json')).json();
    if (build.digest && build.digest !== digest) {
      await start(build);
      digest = build.digest;
    }
    const message = build.error || build.id + ' · revision ' + build.revision;
    if (status.textContent !== message) status.textContent = message;
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : 'Preview unavailable.';
  } finally { window.setTimeout(refresh, 550); }
}
void refresh();
