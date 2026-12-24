// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { compileSchema } from '../../sdk/sqlite.ts';
import { eventQueries, queryHost } from './query.ts';

function fixture() {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const sql = new Uint8Array(memory.buffer, 1024, 164);
  const window = new DataView(memory.buffer, 0, 512);
  sql.set(compileSchema(JSON.stringify({
    version: 2,
    tables: [
      { since: 1, table: 'items', rows: 4, columns: [{ name: 'price', type: 'i64' }] },
      { since: 2, table: 'labels', rows: 3, columns: [{ name: 'tag', type: 'u8' }, { name: 'qty', type: 'i32' }] },
    ],
    queries: [],
  })).bytes);
  const guest = () => ({ memory, tasc_sqlite: () => 1024, tasc_data: () => 0 });
  return { window, sql, query: queryHost(guest), guest };
}

test('SQL2 browser queries preserve wide signed values, physical positions and sparse offsets', () => {
  const { window, query } = fixture();
  const wide = (1n << 61n) + 1n;
  window.setBigInt64(8, -wide, true);
  window.setBigInt64(16, wide, true);
  window.setBigInt64(24, wide + 1n, true);
  assert.deepEqual([0,1,2,3,4,5].map(op => query(0, 0, op, wide, 0)), [3,2,2,2,4,3]);
  assert.equal(query(0, 0, 1, wide, 1), 4);
  assert.equal(query(0, 0, 1, wide, 2), 0);
  assert.equal(query(0, 255, 0, 0n, 0), 0);
  assert.equal(query(0, 255, 0, 1n, 0), 2);
  window.setUint8(37, 254);
  window.setInt32(38, -123, true);
  assert.equal(query(1, 0, 0, 254n, 0), 2);
  assert.equal(query(1, 1, 0, -123n, 0), 2);
  window.setInt32(38, 0, true);
  assert.equal(query(1, 1, 0, 0n, 0), 2);
});

test('SQL2 browser queries reject bad fields, types, tail bytes, and schema versions', () => {
  const { query, window } = fixture();
  assert.equal(query(2, 0, 0, 0n, 0), -1);
  assert.equal(query(0, 1, 0, 0n, 0), -1);
  assert.equal(query(0, 0, 6, 0n, 0), -1);
  assert.equal(query(0, 0, 0, 0n, -1), -1);
  assert.equal(query(1, 0, 0, -1n, 0), -1);
  assert.equal(query(1, 1, 0, 1n << 31n, 0), -1);
  window.setUint8(511, 1);
  assert.equal(query(0, 0, 0, 0n, 0), -1);
  for (const [at, value] of [[4, 3], [5, 5], [8, 2], [163, 1]]) {
    const bad = fixture();
    bad.sql[at] = value;
    assert.equal(bad.query(0, 0, 0, 0n, 0), -1);
  }
});

test('SQL2 permits eight calls per event, including failed queries', () => {
  const { guest } = fixture();
  const host = eventQueries(guest);
  const empty = () => host.query(0, 0, 0, 42n, 0);
  assert.equal(empty(), -1);
  host.beginEvent();
  assert.equal(host.query(-1, 0, 0, 42n, 0), -1);
  for (let i = 0; i < 7; ++i) assert.equal(empty(), 0);
  assert.equal(empty(), -1);
  host.beginEvent();
  assert.equal(empty(), 0);
});
