// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { assertNoWrites, databaseAreas, flashCounters, readDatabase } from './db-image.mjs';

const crc = bytes => crc32(bytes, 0xffffffff);

// Build IDF-format entries independently of the reader, including an unused
// namespace, a stale chunk and a live blob split across two physical pages.
function fixture(t, legacy = false, change = () => {}) {
  const folder = mkdtempSync(join(tmpdir(), 'tasc-db-image-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, 'device.bin');
  const bytes = Buffer.alloc(0x400000, 255);
  function page(number) {
    const start = 0x9000 + number * 4096;
    const data = bytes.subarray(start, start + 4096);
    data.writeUInt32LE(0xfffffffe, 0);
    data.writeUInt32LE(number, 4);
    data[8] = 0xfe;
    data.writeUInt32LE(crc(data.subarray(4, 28)), 28);
    let at = 0;
    return (namespace, key, type, chunk, value) => {
      const payload = type === 0x42 || type === 0x41;
      const span = 1 + (payload ? Math.ceil(value.length / 32) : 0);
      const entry = data.subarray(64 + at * 32, 64 + (at + span) * 32);
      entry.set([namespace, type, span, chunk]);
      entry.fill(0, 8, 24);
      entry.write(key, 8);
      if (payload) {
        entry.writeUInt16LE(value.length, 24);
        entry.writeUInt32LE(crc(value), 28);
        entry.set(value, 32);
      } else entry.set(value, 24);
      entry.writeUInt32LE(crc(Buffer.concat([entry.subarray(0, 4), entry.subarray(8, 32)])), 4);
      for (let i = 0; i < span; i++, at++) data[32 + (at >> 2)] &= ~(1 << (2 * (at & 3)));
    };
  }
  const file = Buffer.alloc(2048, 45);
  file.write('SQLite format 3\0');
  file.writeUInt16BE(1024, 16);
  file.writeUInt32BE(2, 28);
  const record = Buffer.alloc(legacy ? 276 : 340);
  record[0] = 4;
  record.set(createHash('sha256').update(file).digest(), 240);
  const first = page(0), last = page(1);
  first(0, 'app_store', 1, 255, [3]);
  first(9, 's2', 0x41, 255, Buffer.from('other'));
  if (legacy) {
    record.writeUInt16LE(file.length, 272);
    record[274] = 2;
    bytes.set(file, 0x220000 + 5 * 16384);
    first(3, 's2', 0x41, 255, record);
  } else {
    record.set([2, 0, 4, 96, 95, 4], 272);
    const zone = 0x260000 + 5 * 0x18000;
    bytes.set(file.subarray(0, 1024), zone + 95 * 1024);
    bytes.set(file.subarray(1024), zone + 4 * 1024);
    bytes.set(Buffer.from('stale'), zone);
    change(record);
    first(3, 's2', 0x42, 0, Buffer.from('obsolete'));
    first(3, 's2', 0x42, 128, record.subarray(0, 224));
    last(3, 's2', 0x42, 129, record.subarray(224));
    last(3, 's2', 0x48, 255, [84, 1, 0, 0, 2, 128]);
  }
  writeFileSync(path, bytes);
  return { path, file, bytes };
}

test('reads the committed legacy bank and the mapped image in logical order', t => {
  for (const legacy of [true, false]) {
    const { path, file } = fixture(t, legacy);
    assert.deepEqual(readDatabase(path, 2), file);
    assert.equal(databaseAreas(path, 2).length, 0x38000);
    assert.ok(databaseAreas(path, 3).every(x => x === 255));
    assert.throws(() => readDatabase(path, 1), /committed database reference/);
    assert.throws(() => readDatabase(path, 8), /Invalid database slot/);
  }
});

test('rejects corrupt chunks and unsupported maps before interpreting any rows', t => {
  const { path, bytes } = fixture(t);
  bytes[0xa000 + 96] ^= 1;
  writeFileSync(path, bytes);
  assert.throws(() => readDatabase(path, 2), /NVS data CRC/);
  for (const [at, value, reason] of [[274, 5, /zone/], [275, 97, /cursor/], [276, 96, /block map/],
    [276, 4, /block map/], [278, 1, /unused/], [277, 10, /digest/]]) {
    const bad = fixture(t, false, record => { record[at] = value; });
    assert.throws(() => readDatabase(bad.path, 2), reason);
  }
});

test('read-only checks cover physical programming and erasure as well as logical saves', () => {
  const counters = flashCounters('SQLITE writes=0 programmed=3072 erased=4096 rotations=1');
  assert.deepEqual(counters, { programmed: 3072, erased: 4096, rotations: 1 });
  assert.throws(() => flashCounters('SQLITE writes=0'), /Missing/);
  const sample = { writes: 1, ...counters };
  assertNoWrites(sample, sample);
  for (const key of Object.keys(sample)) assert.throws(() => assertNoWrites(sample, { ...sample, [key]: 0 }));
});
