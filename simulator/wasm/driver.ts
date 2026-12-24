// SPDX-License-Identifier: MPL-2.0
// Browser implementation of the caller side of firmware/main/core.h.
export type CoreKind = 'rust' | 'tinygo';
const pages = ['Splash', 'Home', 'Status', 'About', 'Notes', 'Settings', 'Timer', 'Device', 'Power', 'Sleep'] as const;
export type DisplayAction = 9 | 10 | 11 | 12;
export type ControlAction = DisplayAction | 13 | 14;
export type CoreState = {
  identity: number;
  page: typeof pages[number];
  selection: 0 | 1 | 2 | 3 | 4;
  storage: boolean;
  note: string;
};

type DeviceStorage = Pick<Storage, 'getItem' | 'setItem'>;
type CoreExports = {
  memory: WebAssembly.Memory;
  _initialize?: () => void;
  tasc_identity(): number;
  tasc_enabled(supported: number, ready: number, allowed: number): number;
  tasc_missing(enabled: number, required: number): number;
  tasc_power(flags: number, battery: number): number;
  tasc_step(event: number, state: number, input: number, length: number, draft: number): number;
};

const key = 'tasc.core.note.v1';
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const capacity = 512;
const boot = 0, command = 1, readback = 2;
const show = 1, restart = 4, write = 6, saved = 7;

function encode(text: string) {
  // Reject unpaired UTF-16 surrogates instead of silently saving U+FFFD.
  const bytes = encoder.encode(text);
  if (bytes.length > capacity || decoder.decode(bytes) !== text) throw Error('Use up to 512 valid UTF-8 bytes.');
  return bytes;
}

export async function startCore(kind: CoreKind, storage?: DeviceStorage, binary?: ArrayBuffer) {
  if (kind !== 'rust' && kind !== 'tinygo') throw Error('Unknown Core.');
  const url = new URL(kind === 'rust' ? './rust.wasm' : './tinygo.wasm', import.meta.url);
  if (!binary) {
    const response = await fetch(url);
    if (!response.ok) throw Error('Could not load the WebAssembly Core.');
    binary = await response.arrayBuffer();
  }
  const { instance } = await WebAssembly.instantiate(binary, {
    env: { abort() { throw Error('Core stopped. Restart the simulator.'); } },
  });
  const wasm = instance.exports as unknown as CoreExports;
  wasm._initialize?.();
  const identity = wasm.tasc_identity();
  if (identity !== (kind === 'rust' ? 1 : 2)) throw Error('Unexpected Core identity.');

  // Neither Core allocates. Use a new page instead of assuming where the
  // compiler placed the stack and data. Each buffer is disjoint.
  const state = wasm.memory.grow(1) * 65536;
  const input = state + 516;
  const draft = input + 1033;
  const bytes = new Uint8Array(wasm.memory.buffer);

  function textAt(address: number) {
    const field = bytes.subarray(address, address + capacity + 1);
    const end = field.indexOf(0);
    if (end < 0) throw Error('Unterminated Core buffer.');
    return decoder.decode(field.subarray(0, end));
  }

  function snapshot(): CoreState {
    const page = pages[bytes[state]];
    const selection = bytes[state + 1] as CoreState['selection'];
    const lastRow = page === 'Settings' ? 3 : page === 'Power' ? 2 : page === 'Sleep' ? 0 : 4;
    if (!page || selection > lastRow) throw Error('Invalid Core state.');
    return { identity, page, selection, storage: bytes[state + 2] === 1, note: textAt(state + 3) };
  }

  function step(event: number, data?: Uint8Array) {
    if (data) bytes.set(data, input);
    return wasm.tasc_step(event, state, input, data?.length ?? 0xffffffff, draft);
  }

  function reboot() {
    let stored;
    try {
      if (storage) stored = encode(storage.getItem(key) ?? '');
    } catch { /* Report inaccessible or invalid data as a driver failure. */ }
    if (step(boot, stored) !== show) throw Error('Core startup failed.');
    return snapshot();
  }

  reboot();
  return {
    get state() { return snapshot(); },
    enabled: (supported: number, ready: number, allowed: number) =>
      wasm.tasc_enabled(supported, ready, allowed) >>> 0,
    missing: (enabled: number, required: number) => wasm.tasc_missing(enabled, required) >>> 0,
    power: (flags: number, battery: number) => wasm.tasc_power(flags, battery) >>> 0,
    command(line: string, adjust?: (action: ControlAction) => void) {
      // Only save() can begin a write transaction.
      if (line.startsWith('write ') || line.startsWith('note ')) throw Error('Use the note editor.');
      const action = step(command, encode(line));
      if (action === restart) return reboot();
      if (adjust && action >= 9 && action <= 14) adjust(action as ControlAction);
      else if (action !== show) throw Error('Command unavailable on this page.');
      return snapshot();
    },
    save(text: string) {
      const current = snapshot();
      if (!storage || !current.storage) throw Error('Storage unavailable. Restart the Core to retry.');
      const data = encode(text);
      const line = data.length ? 'write ' + text : 'note clear';
      const action = step(command, encoder.encode(line));
      if (action === saved) return snapshot();
      if (action !== write) throw Error('The Core rejected this note. Check for control characters.');

      let stored;
      try {
        if ((storage.getItem(key) ?? '') !== current.note) throw Error('Stale note');
        storage.setItem(key, textAt(draft));
        const value = storage.getItem(key);
        if (value !== null) stored = encode(value);
      } catch { /* The Core must still receive a failed readback. */ }
      if (step(readback, stored) !== saved) {
        throw Error('Save unconfirmed. Keep a copy and restart the Core to check the note.');
      }
      return snapshot();
    },
  };
}
