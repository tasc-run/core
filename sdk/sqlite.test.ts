// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createPackage, parsePackage } from '../firmware/apps/package.ts';
import { compileSchema } from './sqlite.ts';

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
    const guest = new WebAssembly.Instance(new WebAssembly.Module(wasm)).exports as unknown as {
      _initialize?(): void;
      memory: WebAssembly.Memory;
      tasc_sqlite(): number;
      tasc_data(): number;
      tasc_event(kind: number, key: number, state: number): number;
      tasc_view(state: number, field: number): number;
    };
    guest._initialize?.();
    const memory = Buffer.from(guest.memory.buffer);
    const ptr = guest.tasc_sqlite();
    assert.deepEqual(memory.subarray(ptr, ptr + 164), schema.bytes);
    let state = guest.tasc_event(0, 0, 0);
    for (const key of '1-3=') state = guest.tasc_event(7, key.charCodeAt(0), state);
    const row = guest.tasc_data();
    assert.equal(memory[row], 45);
    assert.equal(memory.readBigInt64LE(row + 17), -2_000_000n);
    state = guest.tasc_event(8, 0, state);
    const value = guest.tasc_view(state, 3);
    assert.equal(memory.toString('ascii', value, memory.indexOf(0, value)), '-2');
  }
});

test('a SQL1 export requires an app-owned data buffer', () => {
  const { wasm, manifest } = parsePackage(read('dist/calculator.tasc'));
  const bad = Buffer.from(wasm);
  const offset = bad.indexOf('tasc_data');
  assert.ok(offset > 0);
  // Replace the name with a permitted, unused export of the same length.
  bad.write('fmaximumf', offset);
  assert.throws(() => createPackage(manifest, bad), /Missing WebAssembly export: tasc_data/);
});
