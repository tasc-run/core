// SPDX-License-Identifier: MPL-2.0
// Independent reader for a stopped or checkpointed, unencrypted QEMU image.
// Follow the committed app_store record. A byte scan cannot distinguish a
// staged block or a stale copy from a live one after a rotation.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';

const block = 1024, bank = 16 * block, zone = 96 * block;
const checksum = bytes => crc32(bytes, 0xffffffff);

function readSlot(path, slot) {
  assert.ok(Number.isInteger(slot) && slot >= 0 && slot < 8, 'Invalid database slot');
  const bytes = readFileSync(path);
  assert.equal(bytes.length, 0x400000, 'Expected a 4 MiB QEMU flash image');
  const old = 0x220000 + slot * 2 * bank, mapped = 0x260000 + slot * 2 * zone;
  return { nvs: bytes.subarray(0x9000, 0xf000), legacy: bytes.subarray(old, old + 2 * bank),
    zones: bytes.subarray(mapped, mapped + 2 * zone) };
}

export function databaseAreas(path, slot) {
  const { legacy, zones } = readSlot(path, slot);
  return Buffer.concat([legacy, zones]);
}

// ESP-IDF NVS pages have a header, two status bits per entry, then 126
// entries. Parse only written entries, including variable-length spans.
// https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/storage/nvs_flash.html
function entries(nvs) {
  const items = [];
  for (let at = 0; at < nvs.length; at += 4096) {
    const page = nvs.subarray(at, at + 4096);
    const state = page.readUInt32LE(0);
    if (state === 0xffffffff) continue;
    assert.ok(state === 0xfffffffe || state === 0xfffffffc, 'Unexpected NVS page state');
    assert.equal(checksum(page.subarray(4, 28)), page.readUInt32LE(28), 'Bad NVS page CRC');
    const written = i => ((page[32 + (i >> 2)] >> (2 * (i & 3))) & 3) === 2;
    for (let i = 0; i < 126; i++) {
      if (!written(i)) continue;
      const start = 64 + i * 32;
      const entry = page.subarray(start, start + 32);
      const [ns, type, span, chunk] = entry;
      assert.ok(span > 0 && i + span <= 126, 'NVS span crosses a page');
      assert.equal(checksum(Buffer.concat([entry.subarray(0, 4), entry.subarray(8)])),
        entry.readUInt32LE(4), 'Bad NVS entry CRC');
      const key = entry.toString('latin1', 8, 24).split('\0')[0];
      const data = entry.subarray(24);
      let payload;
      if (span > 1 || type === 0x42 || type === 0x41) {
        const length = data.readUInt16LE(0);
        assert.equal(Math.ceil(length / 32), span - 1, 'Invalid NVS data length');
        for (let k = 1; k < span; k++) assert.ok(written(i + k), 'Incomplete NVS payload');
        payload = page.subarray(start + 32, start + 32 + length);
        assert.equal(checksum(payload), data.readUInt32LE(4), 'Bad NVS data CRC');
      }
      items.push({ ns, key, type, chunk, data, payload });
      i += span - 1;
    }
  }
  return items;
}

function recordFor(nvs, slot) {
  const items = entries(nvs);
  const namespace = items.filter(e => e.ns === 0 && e.type === 1 && e.key === 'app_store');
  assert.equal(namespace.length, 1, 'Expected one app_store namespace');
  const records = items.filter(e => e.ns === namespace[0].data[0] && e.key === 's' + slot);
  const indices = records.filter(e => e.type === 0x48 || e.type === 0x41);
  assert.equal(indices.length, 1, 'Expected one committed database reference');
  const [{ type, data, payload }] = indices;
  if (type === 0x41) return payload; // Single-page blob predating chunk indices.
  const length = data.readUInt32LE(0), count = data[4], first = data[5];
  assert.ok(length <= 340 && count >= 1 && count <= 6, 'Invalid NVS blob index');
  const chunks = [];
  for (let i = 0; i < count; i++) {
    const part = records.filter(e => e.type === 0x42 && e.chunk === first + i);
    assert.equal(part.length, 1, 'Expected one committed NVS blob chunk');
    chunks.push(part[0].payload);
  }
  const record = Buffer.concat(chunks);
  assert.equal(record.length, length, 'Incomplete NVS blob');
  return record;
}

export function readDatabase(path, slot) {
  const { nvs, legacy, zones } = readSlot(path, slot);
  const record = recordFor(nvs, slot);
  assert.ok(record.length === 276 || record.length === 340, 'Invalid database record size');
  assert.equal(record[0], 4, 'Expected a private SQLite record');
  const size = record.readUInt16LE(272), area = record[274], cursor = record[275];
  let file;
  if (area === 1 || area === 2) {
    assert.ok(record.length === 276 && !cursor && size >= block && size <= bank, 'Invalid legacy bank');
    file = legacy.subarray((area - 1) * bank, (area - 1) * bank + size);
  } else {
    assert.ok(record.length === 340 && (area === 3 || area === 4), 'Invalid database zone');
    assert.ok(size > 0 && size <= 64 && cursor >= size && cursor <= 96, 'Invalid database cursor');
    const map = record.subarray(276, 276 + size);
    assert.ok(map.every(n => n < cursor) && new Set(map).size === size, 'Invalid database block map');
    assert.ok(record.subarray(276 + size).every(n => !n), 'Invalid unused block map');
    file = Buffer.concat(Array.from(map, n => {
      const start = (area - 3) * zone + n * block;
      return zones.subarray(start, start + block);
    }));
  }
  assert.ok(createHash('sha256').update(file).digest().equals(record.subarray(240, 272)), 'Database digest mismatch');
  assert.equal(file.toString('latin1', 0, 16), 'SQLite format 3\0');
  assert.equal(file.readUInt16BE(16), block, 'Expected 1 KiB SQLite pages');
  assert.equal(file.readUInt32BE(28) * block, file.length, 'Unexpected SQLite file length');
  return file;
}

export function flashCounters(line) {
  const fields = line.match(/\bprogrammed=(\d+) erased=(\d+) rotations=(\d+)\b/);
  assert.ok(fields, 'Missing database flash counters');
  const [, programmed, erased, rotations] = fields.map(Number);
  return { programmed, erased, rotations };
}

export function assertNoWrites(before, after) {
  for (const key of ['writes', 'programmed', 'erased', 'rotations'])
    assert.equal(after[key], before[key], 'Unexpected change to ' + key + ' during read-only access');
}
