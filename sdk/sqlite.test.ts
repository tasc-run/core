// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createPackage, parsePackage } from '../firmware/apps/package.ts';
import { queryHost } from '../simulator/core/query.ts';
import { compileSchema, sqliteBindings } from './sqlite.ts';

const sample = { table: 'visits', rows: 4, columns: [
  { name: 'status', type: 'u8' }, { name: 'count', type: 'i32' }, { name: 'timestamp', type: 'i64' },
] };
const compile = (config: unknown) => compileSchema(JSON.stringify(config));
const read = (file: string) => readFileSync(new URL('../examples/calculator/' + file, import.meta.url));

test('SQL1 packs names, tags and row offsets with zero padding', () => {
  const { bytes, stride, rows, columns } = compile(sample);
  assert.equal(bytes.length, 164);
  assert.equal(stride, 13);
  assert.equal(rows, 4);
  assert.deepEqual(columns.map(c => c.offset), [0, 1, 5]);
  const expected = Buffer.alloc(164);
  expected.write('SQL1');
  expected[4] = 3;
  expected[5] = 4;
  expected.write('visits', 8);
  expected.write('status', 24);
  expected[40] = 1;
  expected.write('count', 41);
  expected[57] = 2;
  expected.write('timestamp', 58);
  expected[74] = 3;
  assert.deepEqual(bytes, expected);
  const max = compile({ ...sample, rows: 64, columns: [{ name: 'total', type: 'i64' }] });
  assert.equal(max.rows * max.stride, 512);
});

test('reject ambiguous schemas, unsafe names, invalid types and oversized windows', () => {
  const column = sample.columns[0];
  for (const invalid of [null, {}, [], { ...sample, sql: 'SELECT 1' },
    ...[0, 1.5, 65, '1'].map(rows => ({ ...sample, rows })),
    ...['', 'a'.repeat(16), 'sqlite_map', '_log', '1c', 'a.b', 'a;drop', 'Name', 'é', 'a\0b'].map(table => ({ ...sample, table })),
    ...[null, [], [null], ['column'], [column, column], [{ ...column, name: 'position' }],
      [{ ...column, name: 'sqlite_t' }], [{ ...column, type: 'float' }], [{ ...column, index: 1 }],
      Array.from({ length: 9 }, (_, i) => ({ name: 'a' + i, type: 'u8' }))].map(columns => ({ ...sample, columns })),
    { ...sample, rows: 40 }]) assert.throws(() => compile(invalid));
});

test('both generated row bindings write compatible signed records and read them back', () => {
  const schema = compileSchema(read('sqlite.json').toString());
  for (const path of ['dist/calculator.tasc', 'dist/calculator-go.tasc']) {
    const { wasm } = parsePackage(read(path));
    type Guest = {
      _initialize?(): void;
      memory: WebAssembly.Memory;
      tasc_sqlite(): number;
      tasc_data(): number;
      tasc_event(kind: number, key: number, state: number): number;
      tasc_view(state: number, field: number): number;
    };
    let guest: Guest;
    const host = queryHost(() => guest);
    const calls: Parameters<typeof host>[] = [];
    function query(...args: Parameters<typeof host>) {
      calls.push(args);
      return host(...args);
    }
    guest = new WebAssembly.Instance(new WebAssembly.Module(wasm), { tasc: { query } }).exports as unknown as Guest;
    guest._initialize?.();
    const memory = Buffer.from(guest.memory.buffer);
    const ptr = guest.tasc_sqlite();
    assert.deepEqual(memory.subarray(ptr, ptr + 164), schema.bytes);
    let state = guest.tasc_event(0, 0, 0);
    for (const key of '1-3=') state = guest.tasc_event(7, key.charCodeAt(0), state);
    const row = guest.tasc_data();
    assert.equal(memory[row], 45);
    assert.equal(memory.readBigInt64LE(row + 17), -2_000_000n);
    assert.equal(calls.length, 0);
    // Move the result past a nonempty row whose operator is zero.
    memory.copy(memory, row + 50, row, row + 25);
    memory[row] = 0;
    state = guest.tasc_event(8, 0, state);
    const value = guest.tasc_view(state, 3);
    assert.equal(memory.toString('ascii', value, memory.indexOf(0, value)), '-2');
    guest.tasc_event(8, 0, state);
    assert.deepEqual(calls, [[0, 0, 1, 0n, 0], [0, 0, 1, 0n, 1]]);
  }
});

test('a SQLite export requires an app-owned data buffer', () => {
  const { wasm, manifest } = parsePackage(read('dist/calculator.tasc'));
  const bad = Buffer.from(wasm);
  const offset = bad.indexOf('tasc_data');
  assert.ok(offset > 0);
  // Replace the name with a permitted, unused export of the same length.
  bad.write('fmaximumf', offset);
  assert.throws(() => createPackage(manifest, bad), /Missing WebAssembly export: tasc_data/);
});

const visits = { ...sample, since: 1 };
const stats = { table: 'stats', rows: 1, since: 2, columns: [{ name: 'total', type: 'i32' }] };
const filter = { name: 'recent', table: 'visits', column: 'timestamp', op: 'ge' };
const multi = { version: 2, tables: [visits, stats], queries: [filter] };

test('SQL2 packs ordered migrations and generates typed predicates outside the descriptor', () => {
  const schema = compile(multi);
  const bytes = Buffer.alloc(164);
  bytes.write('SQL2\x02\x02\x00\x00\x01\x04\x03visits\x00\x01status\x00\x02count\x00\x03timestamp\x00' +
    '\x02\x01\x01stats\x00\x02total\x00');
  assert.deepEqual(schema.bytes, bytes);
  assert.deepEqual(schema.tables.map(t => [t.start, t.stride]), [[0, 13], [52, 4]]);
  const queries = ['eq', 'ne', 'lt', 'le', 'gt', 'ge'].map((op, i) => ({
    ...filter, name: 'q' + i, op, column: ['status', 'count', 'position', 'timestamp', 'total', 'timestamp'][i],
    table: i === 4 ? 'stats' : 'visits',
  }));
  const querySchema = compile({ ...multi, queries });
  assert.deepEqual(querySchema.bytes, bytes);
  assert.deepEqual(querySchema.queries.map(q => [q.index, q.field, q.code, q.type]),
    [[0, 0, 0, 'u8'], [0, 1, 1, 'i32'], [0, 255, 2, 'i32'], [0, 2, 3, 'i64'], [1, 0, 4, 'i32'], [0, 2, 5, 'i64']]);
  assert.match(sqliteBindings(querySchema, 'rust'), /query_q5\(value: i64, offset: u32\)/);
  assert.match(sqliteBindings(querySchema, 'go'), /QueryQ4\(value int32, offset uint32\)/);
  assert.doesNotMatch(sqliteBindings(compile({ ...multi, queries: [] }), 'rust'), /tasc_query/);
  const full = Array.from({ length: 4 }, (_, n) => ({ ...stats, table: 'stats' + n, since: 1, rows: 32 }));
  assert.equal(compile({ version: 1, tables: full, queries: [] }).tables[3].start, 384);
});

test('SQL2 rejects ambiguous migrations, overflow, unknown predicates and SQL text', () => {
  const long = { ...visits, columns: Array.from({ length: 8 }, (_, i) => ({ name: 'a'.repeat(14) + i, type: 'u8' })) };
  for (const invalid of [
    ...[0, 1, 3, '2', null].map(version => ({ ...multi, version })),
    ...[[], [stats], [visits, visits, stats], [visits, { ...stats, since: 3 }], [visits, stats, { ...visits, table: 'old' }],
      [visits, { ...stats, since: 1.5 }], [visits, { ...stats, since: '2' }], [visits, { ...stats, sql: 'DELETE' }],
      [{ ...visits, rows: 39 }, { ...stats, rows: 2 }], [long, stats],
      Array.from({ length: 5 }, (_, i) => ({ ...stats, table: 'a' + i, since: i ? 2 : 1 }))].map(tables => ({ ...multi, tables })),
    ...[null, 'SELECT *', [filter, filter], [{ ...filter, op: 'like' }], [{ ...filter, name: 'a;drop' }],
      [{ ...filter, table: 'missing' }], [{ ...filter, column: 'missing' }], [{ ...filter, sql: 'SELECT 1' }]]
      .map(queries => ({ ...multi, queries })),
  ]) assert.throws(() => compile(invalid));
});

test('SQL3 keeps the SQL2 layout within each page and makes paging independent of queries', () => {
  const legacy = compile(multi);
  assert.doesNotMatch(sqliteBindings(legacy, 'rust'), /tasc_page/);
  assert.doesNotMatch(sqliteBindings(legacy, 'go'), /tascPage/);
  for (const pages of [2, 8, 9, 64]) {
    for (const queries of [[], [filter]]) {
      const schema = compile({ ...multi, pages, queries });
      const expected = Buffer.from(legacy.bytes);
      expected.write('SQL3');
      expected[6] = pages;
      assert.deepEqual(schema.bytes, expected);
      assert.deepEqual(schema.tables, legacy.tables);
      const rust = sqliteBindings(schema, 'rust');
      assert.match(rust, /fn tasc_page\(page: i32\) -> i32/);
      assert.ok(rust.includes('pub const DB_PAGES: u32 = ' + pages));
      assert.match(rust, /pub fn db_page\(page: u32\) -> bool/);
      assert.match(rust, /pub fn db_current_page\(\) -> u32/);
      assert.equal(rust.includes('tasc_query'), queries.length > 0);
      const go = sqliteBindings(schema, 'go');
      assert.match(go, /go:wasmimport tasc page/);
      assert.ok(go.includes('const DBPages uint32 = ' + pages));
      assert.match(go, /func DBPage\(page uint32\) bool/);
      assert.match(go, /func DBCurrentPage\(\) uint32/);
      assert.equal(go.includes('tascQuery'), queries.length > 0);
    }
  }
});

test('SQL3 rejects invalid page counts and enforces the window size on each page', () => {
  for (const pages of [-1, 0, 1, 2.5, 65, 256, '4', null, false, {}, []])
    assert.throws(() => compile({ ...multi, pages }), /SQLite pages/);
  assert.throws(() => compile({ ...sample, pages: 2 }), /must specify exactly/);
  assert.throws(() => compile({ ...multi, pages: 8, tables: [{ ...visits, rows: 40 }, stats] }), /512-byte/);
  assert.throws(() => compile({ ...multi, pages: 2, page: 1 }), /must specify exactly/);
});

test('a paged guest must export its SQLite descriptor and data window', () => {
  const { manifest, wasm } = parsePackage(readFileSync(new URL('../examples/ledger/dist/ledger.tasc', import.meta.url)));
  assert.ok(WebAssembly.Module.imports(new WebAssembly.Module(wasm)).some(i => i.module === 'tasc' && i.name === 'page'));
  for (const [name, replacement] of [['tasc_sqlite', '_initialize'], ['tasc_data', 'fmaximumf']]) {
    const bad = Buffer.from(wasm);
    const offset = bad.indexOf(name);
    assert.ok(offset > 0);
    bad.write(replacement, offset);
    assert.throws(() => createPackage(manifest, bad), new RegExp('Missing WebAssembly export: ' + name));
  }
});
