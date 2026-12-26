// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { startCore, type CoreKind } from './driver.ts';

async function boot(kind: CoreKind) {
  const bytes = readFileSync(new URL(kind + '.wasm', import.meta.url));
  return startCore(kind, undefined, Uint8Array.from(bytes).buffer);
}

const rejected = 0xffffffff;
const ring = 64, found = 128;
const begin = 1, request = 2, approve = 3, cancel = 4, pause = 5, resume = 6, forget = 7;
const nearby = 8, away = 9, scan = 10, sound = 11, stop = 12, expire = 13, block = 14, clear = 15;

for (const kind of ['rust', 'tinygo'] as const) {
  test(kind + ' requires local pairing consent and an owner scan before ringing', async () => {
    const { find } = await boot(kind);
    for (const phone of [1, 2]) {
      const other = 3 - phone;
      const pending = phone * 16 + 2, active = pending + 1, paused = active + 3;
      assert.equal(find(0, request, phone), rejected);
      assert.equal(find(0, begin, 0), 1);
      assert.equal(find(1, request, phone), pending);
      assert.equal(find(pending, request, other), rejected);
      assert.equal(find(pending, approve, phone), rejected);
      assert.equal(find(pending, approve, 0), active);
      for (const state of [1, pending]) {
        for (const action of [cancel, expire, block]) assert.equal(find(state, action, 0), 0);
      }
      assert.equal(find(active, scan, other), rejected);
      assert.equal(find(active, sound, phone), rejected);
      assert.equal(find(active, scan, phone), active | found);
      assert.equal(find(active | found, sound, other), rejected);
      const ringing = find(active | found, sound, phone);
      assert.equal(ringing, active | found | ring);
      assert.equal(find(ringing, sound, phone), rejected);
      assert.equal(find(ringing, stop, 0), active | found);
      assert.equal(find(ringing, clear, 0), active);
      assert.equal(find(ringing, pause, 0), paused);
      assert.equal(find(ringing, block, 0), paused);
      assert.equal(find(paused, scan, phone), rejected);
      assert.equal(find(paused, sound, phone), rejected);
      assert.equal(find(paused, resume, phone), rejected);
      assert.equal(find(paused, resume, 0), active);
      assert.equal(find(paused, forget, 0), 0);
    }
  });

  test(kind + ' allows a bystander safety sound only after separation timeout', async () => {
    const { find } = await boot(kind);
    const active = 19, separated = 20, alert = 21;
    assert.equal(find(active, away, 2), rejected);
    assert.equal(find(active | found | ring, away, 1), separated);
    assert.equal(find(separated, sound, 2), rejected);
    assert.equal(find(separated, scan, 1), rejected);
    assert.equal(find(separated, nearby, 1), active);
    assert.equal(find(separated, expire, 0), alert);
    assert.equal(find(alert, sound, 1), rejected);
    assert.equal(find(alert, scan, 2), rejected);
    assert.equal(find(alert, nearby, 2), rejected);
    assert.equal(find(alert, sound, 2), alert | ring);
    assert.equal(find(alert | ring, sound, 2), rejected);
    assert.equal(find(alert | ring, stop, 0), alert);
    assert.equal(find(alert | ring, nearby, 1), active);
    assert.equal(find(alert | ring, block, 0), 22);
    assert.equal(find(alert, forget, 2), rejected);
    assert.equal(find(alert, forget, 0), 0);
  });
}

test('Finder accepts only valid state encodings and both cores agree on every byte transition', async () => {
  const [a, b] = await Promise.all([boot('rust'), boot('tinygo')]);
  const valid = new Set([0, 1]);
  for (const phone of [1, 2]) {
    const owner = phone << 4;
    for (const state of [2, 3, 3 | found, 3 | found | ring, 4, 5, 5 | ring, 6]) valid.add(owner | state);
  }
  for (let state = 0; state < 256; state++) {
    for (let event = 0; event <= 16; event++) {
      for (let phone = 0; phone <= 3; phone++) {
        const result = a.find(state, event, phone);
        assert.equal(result, b.find(state, event, phone));
        if (!valid.has(state) || !event || event > 15 || phone > 2) assert.equal(result, rejected);
        else assert.ok(result === rejected || valid.has(result));
      }
    }
  }
  for (const invalid of [-1, 0.9, NaN, Infinity, 256, 0xffffffff, 2 ** 32]) {
    for (const { find } of [a, b]) {
      assert.equal(find(invalid, begin, 0), rejected);
      assert.equal(find(0, invalid, 0), rejected);
      assert.equal(find(0, begin, invalid), rejected);
    }
  }
});
