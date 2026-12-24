// SPDX-License-Identifier: MPL-2.0
import { featureMask } from '../../firmware/drivers/device.ts';
import { coreTimer } from '../profile.ts';
import type { TimerView } from '../wasm/ui.ts';

export const releases = {
  rust: { url: '../timer.tasc', pin: '3326a03b23e89524de6280950b4450d66ac322df71215827b889ca9e9bee0be2' },
  go: { url: '../timer-go.tasc', pin: 'cdbe7fcc283ac5edb678934d2edaa05d5e22f1d5c12bfeb50ee15d59fd94b8d8' },
} as const;
export type Release = keyof typeof releases;
type Store = Pick<Storage, 'getItem' | 'setItem'>;
type Guest = {
  memory: WebAssembly.Memory;
  _initialize?(): void;
  tasc_event(event: number, value: number, state: number): number;
  tasc_view(state: number, field: number): number;
};
export const actions = { restore: 0, toggle: 1, reset: 2, previous: 3, next: 4, tick: 5, suspend: 6 } as const;

export async function fetchTimer(kind: Release) {
  const response = await fetch(new URL(releases[kind].url, import.meta.url));
  if (!response.ok) throw Error('Could not load Timer.');
  return response.arrayBuffer();
}

// The browser executes only these reviewed artifacts. Never instantiate
// arbitrary packages on the UI thread, even if they have a valid trailer.
export async function openTimer(kind: Release, bytes: ArrayBuffer, storage: Store,
                                enabled: () => number) {
  if (bytes.byteLength < 96 || bytes.byteLength > 65624) throw Error('Invalid Timer package size.');
  const body = bytes.slice(0, -32);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
  const pin = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
  const trailer = new Uint8Array(bytes, body.byteLength);
  if (pin !== releases[kind].pin || digest.some((b, i) => trailer[i] !== b))
    throw Error('Unexpected Timer release.');
  const header = new DataView(body);
  const id = new TextDecoder().decode(new Uint8Array(body, 16, header.getUint8(7)));
  const required = header.getUint32(48, true), optional = header.getUint32(52, true);
  if (header.getUint32(0) !== 0x54415343 || header.getUint8(4) !== 1 || header.getUint8(5) !== 2 ||
      id !== 'timer' || header.getUint32(8, true) !== body.byteLength - 56 ||
      required !== featureMask(coreTimer.requires) || optional !== featureMask(coreTimer.optional))
    throw Error('Incompatible Timer package.');
  if (required & ~enabled()) throw Error('Timer requirements unavailable.');
  const { instance } = await WebAssembly.instantiate(body.slice(56), {
    tasc: { feature(bit: number) {
      return +(!!bit && !(bit & (bit - 1)) && !!(bit & enabled() & (required | optional)));
    } },
  });
  const guest = instance.exports as unknown as Guest;
  guest._initialize?.();
  const key = 'tasc.app.' + id + '.v1';
  const stored = storage.getItem(key);
  const record = stored === null ? { state: 0, grant: null } : JSON.parse(stored);
  if (!record || record.state !== (record.state >>> 0)) throw Error('Unreadable Timer state.');
  let persisted: string | null = stored;
  let writable = record.grant === pin && !!(header.getUint8(6) & 2);
  let state: number = record.state;
  let error = false;
  function view(value = state): TimerView {
    const remaining = guest.tasc_view(value, 0), duration = guest.tasc_view(value, 1);
    const running = guest.tasc_view(value, 2);
    if (remaining < 0 || remaining > duration || duration < 1 || duration > 3600 ||
        running >>> 0 > 1 || (running && !remaining) || guest.memory.buffer.byteLength !== 65536)
      throw Error('Invalid Timer view.');
    return { remaining, duration, running: !!running, writable, error };
  }
  function commit(value: number, write: boolean) {
    try {
      if (required & ~enabled() || storage.getItem(key) !== persisted) throw Error('Stale state.');
      const next = JSON.stringify({ state: value, grant: write ? pin : null });
      if (next !== persisted) storage.setItem(key, next);
      if (storage.getItem(key) !== next) throw Error('Readback failed.');
      persisted = next;
      error = false;
    } catch {
      error = true;
      writable = false;
      throw Error('Timer was not saved. Restart Core to check the stored value.');
    }
  }
  function access(write: boolean) {
    if (write === writable) return;
    if (write && !(header.getUint8(6) & 2)) throw Error('Write access was not requested.');
    commit(write ? state : JSON.parse(persisted!).state, write);
    writable = write;
  }
  function send(action: keyof typeof actions, value = 0) {
    if (action !== 'suspend' && required & ~enabled()) throw Error('Timer requirements unavailable.');
    const next = guest.tasc_event(actions[action], value, state) >>> 0;
    const frame = view(next);
    state = next;
    if (writable && action !== 'restore' && (action !== 'tick' || !frame.running)) {
      if (action === 'suspend' && required & ~enabled()) error = true;
      else commit(next, true);
    }
    return { ...frame, error };
  }
  send('restore');
  return { view, send, access, kind, id };
}
