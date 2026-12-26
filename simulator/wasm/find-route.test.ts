// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { startCore, type CoreKind } from './driver.ts';

async function route(kind: CoreKind) {
  const bytes = readFileSync(new URL(kind + '.wasm', import.meta.url));
  return (await startCore(kind, undefined, Uint8Array.from(bytes).buffer)).findRoute;
}

test('Find routes agree on every flag combination at time and hop boundaries', async () => {
  const routes = await Promise.all([route('rust'), route('tinygo')]);
  // Enumerate only allowed cases, leaving all other flags denied by default.
  for (const age of [0, 1, 899, 900, 0xffffffff]) {
    for (const hops of [0, 1, 2, 3, 0xffffffff]) {
      const expected = new Uint8Array(4096);
      if (age < 900 && hops <= 2) {
        for (const fresh of [0, 128]) for (const online of [0, 256]) for (const full of [0, 1024]) {
          const allowed = 1 | 2048 | fresh | online | full;
          if (age === 0 && hops === 0) expected[allowed | 4] = fresh ? 1 : 2;
          if (hops === 0 && fresh) expected[allowed | 8] = 3;
          if (hops < 2) expected[allowed | 16] = 4;
          expected[allowed | 32] = online ? 6 : full ? 0 : 5;
          expected[allowed | 64] = 7;
        }
      }
      for (const findRoute of routes) {
        for (const [flags, want] of expected.entries()) {
          assert.equal(findRoute(flags, age, hops), want, 'Find ' + [flags, age, hops].join('/'));
        }
      }
    }
  }
});

test('invalid inputs cannot wrap into a fresh and consented Find packet', async () => {
  for (const findRoute of await Promise.all([route('rust'), route('tinygo')])) {
    const owner = 1 | 2048 | 64;
    for (let bit = 12; bit < 32; bit++) assert.equal(findRoute(owner + 2 ** bit, 0, 0), 0);
    for (const bad of [NaN, Infinity, -1, 0.1, 2 ** 32, -(2 ** 32)]) {
      assert.equal(findRoute(owner + bad, 0, 0), 0);
      assert.equal(findRoute(owner, bad, 0), 0);
      assert.equal(findRoute(owner, 0, bad), 0);
    }
  }
});
