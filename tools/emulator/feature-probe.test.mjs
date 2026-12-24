// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { featureProbe } from './feature-probe.mjs';

const rust = readFileSync(new URL('../../firmware/apps/rust.wasm', import.meta.url));
const original = Buffer.from(rust);
const probe = new WebAssembly.Module(featureProbe(rust));
const expected = new Map([[1, 1], [8, 1], [2, 1], [4, 0], [256, 0], [4096, 1], [8192, 1], [32768, 0], [0, 0], [3, 0], [0x80000000, 0]]);

test('the Notes probe traps for every incorrect capability response', () => {
  for (const wrong of expected.keys()) {
    const { exports } = new WebAssembly.Instance(probe, { tasc: {
      feature: mask => expected.get(mask >>> 0) ^ Number((mask >>> 0) === wrong),
      note_read: assert.fail,
      note_write: assert.fail,
    } });
    assert.throws(() => exports.buffer(), WebAssembly.RuntimeError);
  }
});

test('the probe preserves Rust Notes storage and validation', () => {
  assert.deepEqual(rust, original);
  const seen = [];
  const note = Buffer.from('Caffè a Torino\nGiovedì → 08:30');
  let writes = 0;
  const { exports } = new WebAssembly.Instance(probe, { tasc: {
    feature(mask) {
      seen.push(mask >>> 0);
      return expected.get(mask >>> 0);
    },
    note_read(pointer, capacity) {
      assert.equal(capacity, 512);
      new Uint8Array(exports.memory.buffer, pointer, capacity).set(note);
      return note.length;
    },
    note_write(pointer, length) {
      assert.deepEqual(Buffer.from(exports.memory.buffer, pointer, length), note);
      writes++;
      return length;
    },
  } });
  const ptr = exports.buffer();
  assert.deepEqual(seen, [...expected.keys()]);
  const bytes = new Uint8Array(exports.memory.buffer, ptr, 512);
  for (const [first, length] of [[255, 1], [31, 1], [97, 513]]) {
    bytes[0] = first;
    assert.equal(exports.save(length), -1);
  }
  assert.equal(writes, 0);
  assert.equal(exports.load(), note.length);
  assert.equal(exports.save(note.length), note.length);
  assert.equal(writes, 1);
});
