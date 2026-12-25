// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { compileSchema } from '../../sdk/sqlite.ts';
import { sqliteCodec } from './sqlite.ts';

const read = (file: string) => readFileSync(new URL(file, import.meta.url));
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const descriptor = compileSchema(read('../../examples/calculator/sqlite.json').toString()).bytes;

test('the SQLite codec tracks its firmware sources and needs no host imports', () => {
  const sums = JSON.parse(read('sqlite-sha256.json').toString());
  assert.deepEqual(Object.keys(sums), ['sqlite-build.mjs', 'sqlite.c', '../../firmware/main/app_db.c',
    '../../firmware/main/app_db.h', '../../firmware/main/app_pager.h', '../../firmware/main/sqlite_build.c', 'sqlite.wasm']);
  for (const file of Object.keys(sums)) assert.equal(sha(read(file)), sums[file], file);
  const module = new WebAssembly.Module(read('sqlite.wasm'));
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  assert.equal(WebAssembly.Module.customSections(module, 'tasc.notices').length, 1);
});

test('Calculator images match the native SQL2 encoder and open independently in SQLite', async t => {
  const codec = await sqliteCodec();
  assert.equal(await sqliteCodec(), codec);
  const view = new Uint8Array(512);
  const values = new DataView(view.buffer);
  values.setUint8(0, '*'.charCodeAt(0));
  values.setBigInt64(1, 6000000n, true);
  values.setBigInt64(9, 7000000n, true);
  values.setBigInt64(17, 42000000n, true);
  values.setInt32(250, 1, true);
  const image = codec.encode(descriptor, view);
  // 6 * 7 from firmware/main/app_db.c and the pinned SQLite 3.55 amalgamation.
  assert.equal(sha(image), '1c2e2b8b897abacf7681406638b8e7872735c040caa488586241cecfdd938962');
  assert.deepEqual(codec.decode(descriptor, image), view);
  const dir = mkdtempSync(join(tmpdir(), 'tasc-codec-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'calculator.sqlite');
  writeFileSync(file, image);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 2);
    assert.equal(db.prepare('SELECT completed FROM stats').get()?.completed, 1);
    assert.equal(db.prepare('SELECT result FROM history').get()?.result, 42000000);
  } finally { db.close(); }
});

test('invalid images and rows cannot reuse earlier data or overwrite returned buffers', async () => {
  const codec = await sqliteCodec();
  const zeros = new Uint8Array(512);
  const image = codec.encode(descriptor, zeros);
  const original = image.slice();
  assert.throws(() => codec.decode(descriptor, image.subarray(0, 512)), /SQLite/);
  assert.throws(() => codec.decode(descriptor, new Uint8Array(16385)), /SQLite/);
  assert.throws(() => codec.decode(descriptor.subarray(1), image), /SQLite/);
  assert.throws(() => codec.encode(descriptor, zeros.subarray(1)), /SQLite/);
  assert.throws(() => codec.encode(descriptor, zeros.slice().fill(1, 511)), /SQLite/);
  const another = codec.encode(descriptor, zeros.slice().fill(1, 250, 251));
  assert.notDeepEqual(another, original);
  assert.deepEqual(image, original);
  assert.deepEqual(codec.decode(descriptor, image), zeros);
});

const contacts = read('../../examples/contacts/sqlite.json').toString();
const people = compileSchema(contacts).bytes;

test('Contacts stores all four windows in one SQLite table with native SQL3 bytes', async t => {
  const codec = await sqliteCodec();
  const rows = new Uint8Array(4 * 512);
  for (let i = 0; i < 64; i++) {
    const suffix = String(i).padStart(2, '0');
    rows.set(Buffer.from('Contact ' + suffix), i * 32);
    rows.set(Buffer.from('+39000000' + suffix), i * 32 + 16);
  }
  const image = codec.encode(people, rows);
  // Same rows encoded natively by db_encode_pages with the pinned SQLite build.
  assert.equal(sha(image), 'ad97ddfe5359885d561a9eca4461e50ff087403f9a1da747834f663e466da3d3');
  assert.deepEqual(codec.decode(people, image), rows);
  const dir = mkdtempSync(join(tmpdir(), 'tasc-contacts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'contacts.sqlite');
  writeFileSync(file, image);
  const db = new DatabaseSync(file);
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 1);
    const query = db.prepare('SELECT * FROM people ORDER BY position');
    query.setReadBigInts(true);
    const records = query.all();
    assert.equal(records.length, 64);
    const view = new DataView(rows.buffer);
    records.forEach((row, i) => {
      assert.equal(row.position, BigInt(i));
      for (const [j, key] of ['n0', 'n1', 'p0', 'p1'].entries())
        assert.equal(row[key], view.getBigInt64(i * 32 + j * 8, true));
    });
    db.exec('UPDATE people SET position = 64 WHERE position = 63');
  } finally { db.close(); }
  assert.throws(() => codec.decode(people, readFileSync(file)), /SQLite/);
});

test('SQL3 preserves holes and rejects mismatched window counts and nonzero padding', async () => {
  const codec = await sqliteCodec();
  const rows = new Uint8Array(2048);
  for (const i of [0, 15, 16, 48, 63]) rows[i * 32] = i + 1;
  const image = codec.encode(people, rows);
  const decoded = codec.decode(people, image);
  assert.deepEqual(decoded, rows);
  assert.deepEqual(codec.encode(people, decoded), image);
  for (const length of [512, 1536, 2047, 2049])
    assert.throws(() => codec.encode(people, new Uint8Array(length)), /SQLite/);
  for (const pages of [0, 5, 64]) {
    const invalid = people.slice();
    invalid[6] = pages;
    assert.throws(() => codec.decode(invalid, image), /SQLite/);
    assert.throws(() => codec.encode(invalid, rows), /SQLite/);
  }
  const schema = JSON.parse(contacts);
  schema.tables[0].rows = 15;
  const padded = compileSchema(JSON.stringify(schema)).bytes;
  for (let page = 0; page < 4; page++) {
    const view = new Uint8Array(2048);
    view[page * 512 + 511] = 1;
    assert.throws(() => codec.encode(padded, view), /SQLite/);
  }
});
