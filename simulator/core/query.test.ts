// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { compileSchema } from '../../sdk/sqlite.ts';
import { eventQueries, queryHost, widgetEvents } from './query.ts';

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

function paged(pages = 3, version = 1) {
  const { guest, sql, window } = fixture();
  const items = { since: 1, table: 'items', rows: 4, columns: [{ name: 'price', type: 'i64' }] };
  const labels = { since: 2, table: 'labels', rows: 3, columns: [{ name: 'tag', type: 'u8' }] };
  sql.set(compileSchema(JSON.stringify({
    version, pages, tables: version === 1 ? [items] : [items, labels], queries: [],
  })).bytes);
  return { host: eventQueries(guest), window, sql };
}

test('SQL3 switches only clean pages and resets the four-change budget per event', () => {
  const { host, window, sql } = paged();
  host.open(true);
  sql[6] = 8; // Mutating guest memory cannot enlarge the host's frozen layout.
  assert.equal(host.page(1), -1);
  host.run(() => {
    assert.equal(host.page(-1), 0);
    assert.equal(host.page(-2), -1);
    assert.equal(host.page(3), -1);
    window.setBigInt64(8, 77n, true);
    assert.equal(host.page(1), -1);
    return 0;
  });
  host.run(() => {
    assert.equal(host.query(0, 0, 0, 77n, 0), 2);
    assert.equal(host.page(1), 1);
    assert.equal(host.query(0, 0, 0, 77n, 0), 0);
    assert.equal(host.page(1), 1);
    assert.equal(host.page(2), 2);
    assert.equal(host.page(1), 1);
    assert.equal(host.page(0), 0);
    assert.equal(host.page(1), -1);
    assert.equal(window.getBigInt64(8, true), 77n);
    return 0;
  });
  assert.equal(host.run(() => host.page(1)), 1);
  assert.throws(() => host.run(() => { throw Error('trap'); }), /trap/);
  assert.equal(host.page(0), -1);
});

test('SQL3 keeps the 64th page separate from page zero and rejects a 65th page', () => {
  let saved: string | null = null;
  const storage = {
    getItem: () => saved,
    setItem: (_: string, value: string) => { saved = value; },
  };
  const writer = paged(64);
  writer.host.open(true, 'app', storage);
  writer.host.run(() => {
    assert.equal(writer.host.page(64), -1);
    assert.equal(writer.host.page(63), 63);
    writer.window.setBigInt64(24, 42n, true);
    return 0;
  });
  const reader = paged(64);
  reader.host.open(false, 'app', storage);
  assert.equal(reader.window.getBigInt64(24, true), 0n);
  assert.equal(reader.host.run(() => reader.host.page(63)), 63);
  assert.equal(reader.window.getBigInt64(24, true), 42n);
  const invalid = paged(64);
  invalid.sql[6] = 65;
  assert.throws(() => invalid.host.open(true), /Invalid/);
});

test('SQL3 promotes legacy rows on a writable checkpoint and verifies every stored schema', () => {
  const legacy = Buffer.alloc(512);
  legacy.writeBigInt64LE(123n);
  let saved = legacy.toString('base64');
  const storage = {
    getItem: () => saved,
    setItem: (_: string, value: string) => { saved = value; },
  };
  const reader = paged();
  reader.host.open(false, 'app', storage);
  assert.equal(reader.window.getBigInt64(0, true), 123n);
  assert.equal(reader.host.run(() => reader.host.page(2)), 2);
  assert.equal(reader.window.getBigInt64(0, true), 0n);
  assert.equal(saved, legacy.toString('base64'));
  const writer = paged();
  writer.host.open(true, 'app', storage);
  writer.host.run(() => writer.host.page(1), false);
  assert.equal(saved, legacy.toString('base64'));
  writer.host.run(() => { writer.window.setBigInt64(8, -8n, true); return 0; });
  const first = saved;
  const upgrade = paged(3, 2);
  upgrade.host.open(true, 'app', storage);
  assert.equal(upgrade.window.getBigInt64(0, true), 123n);
  assert.equal(saved, first);
  assert.equal(upgrade.host.run(() => upgrade.host.page(1)), 1);
  assert.equal(upgrade.window.getBigInt64(8, true), -8n);
  assert.equal(upgrade.window.getUint8(32), 0);
  assert.notEqual(saved, first);
  const next = saved;
  const renamed = paged(3, 2);
  renamed.sql[11] = 'a'.charCodeAt(0);
  for (const bad of [renamed, paged(3, 1), paged(4, 2)])
    assert.throws(() => bad.host.open(true, 'app', storage), /Incompatible/);
  assert.throws(() => eventQueries(fixture().guest).open(true, 'app', storage), /downgrade/);
  assert.equal(saved, next);
  const corrupt = Buffer.from(saved, 'base64');
  corrupt[corrupt.length - 1] = 1;
  saved = corrupt.toString('base64');
  assert.throws(() => paged(3, 2).host.open(true, 'app', storage), /Invalid private rows/);
});

test('widget views share the event budget and both fields must validate before saving', () => {
  const { host, window } = paged();
  let writes = 0;
  host.open(true, 'app', { getItem: () => null, setItem: () => { writes++; } });
  const match = () => host.query(0, 0, 0, 42n, 0);
  const step = widgetEvents({
    tasc_event(_event, key, state) {
      assert.equal(state, 0);
      window.setBigInt64(0, 42n, true);
      for (let i = 0; i < 7; i++) assert.equal(match(), 1);
      return key;
    },
    tasc_view(state, field) {
      assert.equal(match(), field === 3 ? 1 : -1);
      return field === 4 && state === 1 ? 99 : field;
    },
  }, host, offset => {
    if (offset === 99) throw Error('Invalid caption');
    return String(offset);
  });
  assert.throws(() => step(7, 1), /Invalid caption/);
  assert.equal(writes, 0);
  assert.equal(match(), -1);
  assert.deepEqual(step(7, 2), { value: '3', caption: '4' });
  assert.equal(writes, 1);
});
