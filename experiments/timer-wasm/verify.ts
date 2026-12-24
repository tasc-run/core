// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parsePackage } from '../../firmware/apps/package.ts';

export const releases = ['timer', 'timer-go'] as const;
export const apps = new URL('../../firmware/apps/', import.meta.url);

export function sourceHashes() {
  const sources = ['build.ts', 'go.mod', 'sdk/events.go', 'sdk/events.rs', 'timer.go', 'timer.rs'];
  return Object.fromEntries(sources.map(path => [
    path, createHash('sha256').update(readFileSync(new URL(path, import.meta.url))).digest('hex'),
  ]));
}

// Instantiate only the two trusted examples. Package inspection never executes guest code.
function guest(bytes: Uint8Array) {
  const { wasm } = parsePackage(bytes);
  const module = new WebAssembly.Module(wasm);
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  const api = new WebAssembly.Instance(module).exports as unknown as {
    memory: WebAssembly.Memory;
    _initialize?: () => void;
    tasc_event(event: number, value: number, state: number): number;
    tasc_view(state: number, field: number): number;
  };
  api._initialize?.();
  assert.equal(api.memory.buffer.byteLength, 65536);
  return api;
}

export function verifyTimers(packages: Uint8Array[]) {
  assert.equal(packages.length, 2);
  const guests = packages.map(guest);
  // Event, argument, remaining seconds, duration seconds, running.
  const steps = [
    [0, 0, 1500, 1500, 0], [3, 0, 900, 900, 0], [3, 0, 300, 300, 0],
    [3, 0, 60, 60, 0], [3, 0, 2700, 2700, 0], [4, 0, 60, 60, 0],
    [1, 0, 60, 60, 1], [5, 23, 37, 60, 1], [4, 0, 37, 60, 1],
    [1, 0, 37, 60, 0], [5, 1, 37, 60, 0], [1, 0, 37, 60, 1],
    [6, 0, 37, 60, 0], [1, 0, 37, 60, 1], [0, 0, 37, 60, 0],
    [1, 0, 37, 60, 1], [5, 37, 0, 60, 0], [0, 0, 0, 60, 0],
    [1, 0, 60, 60, 1], [5, 0xffffffff, 0, 60, 0], [2, 0, 60, 60, 0],
    [1, 0, 60, 60, 1], [5, 10, 50, 60, 1], [2, 0, 60, 60, 0],
  ];
  let state = 0;
  for (const [event, value, ...expected] of steps) {
    const next = guests.map(app => app.tasc_event(event, value, state) >>> 0);
    assert.equal(next[0], next[1], 'both languages must persist the same word');
    state = next[0];
    for (const app of guests) {
      assert.deepEqual([0, 1, 2].map(field => app.tasc_view(state, field)), expected);
    }
  }
  for (const [from, to] of [[0, 1], [1, 0]]) {
    const running = guests[from].tasc_event(1, 0, state);
    const saved = guests[from].tasc_event(5, 11, running);
    const fresh = guest(packages[to]);
    const restored = fresh.tasc_event(0, 0, saved);
    assert.deepEqual([0, 1, 2].map(field => fresh.tasc_view(restored, field)), [49, 60, 0]);
    assert.equal(fresh.tasc_event(0, 0, 0xffffffff), fresh.tasc_event(0, 0, 0));
  }
}
