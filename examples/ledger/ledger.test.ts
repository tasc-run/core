// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parsePackage } from '../../firmware/apps/package.ts';
import { compileSchema } from '../../sdk/sqlite.ts';
import { compileUI } from '../../sdk/tsx.ts';
import { eventQueries } from '../../simulator/core/query.ts';

const read = (name: string) => readFileSync(new URL(name, import.meta.url));
const layout = compileUI(read('ui.tsx').toString());
const descriptor = compileSchema(read('sqlite.json').toString()).bytes;
const manifest = JSON.parse(read('app.json').toString());

type Guest = {
  memory: WebAssembly.Memory;
  _initialize?(): void;
  tasc_event(kind: number, key: number, state: number): number;
  tasc_view(state: number, field: number): number;
  tasc_data(): number;
  tasc_ui(): number;
  tasc_sqlite(): number;
};

function launch(revision: number, files: Map<string, string>, writable = true) {
  const name = revision === 1 ? 'ledger' : 'ledger-go';
  const { manifest: actual, wasm } = parsePackage(read('dist/' + name + '.tasc'));
  assert.deepEqual(actual, { ...manifest, revision });
  let guest: Guest;
  const host = eventQueries(() => guest);
  const module = new WebAssembly.Module(wasm);
  guest = new WebAssembly.Instance(module, { tasc: { page: host.page, query: host.query } }).exports as unknown as Guest;
  guest._initialize?.();
  const memory = Buffer.from(guest.memory.buffer);
  assert.equal(memory.length, 65536);
  assert.deepEqual(memory.subarray(guest.tasc_ui(), guest.tasc_ui() + 144), layout);
  assert.deepEqual(memory.subarray(guest.tasc_sqlite(), guest.tasc_sqlite() + 164), descriptor);
  host.open(writable, manifest.id, {
    getItem: key => files.get(key) ?? null,
    setItem: (key, value) => files.set(key, value),
  });
  const rows = memory.subarray(guest.tasc_data(), guest.tasc_data() + 512);
  function field(index: number) {
    const start = guest.tasc_view(0, index);
    return memory.toString('ascii', start, memory.indexOf(0, start));
  }
  function check(key: string, page: number, expected: string) {
    assert.equal(host.run(() => guest.tasc_event(key ? 7 : 0, key.charCodeAt(0) || 0, 0), !!key), 0);
    assert.equal(field(4), 'Page ' + page + ' of 8');
    assert.equal(field(3), expected);
  }
  return { rows, check };
}

for (const revision of [1, 2]) {
  test('Ledger revision ' + revision + ' writes all pages and restores in the other language', () => {
    const files = new Map<string, string>();
    const writer = launch(revision, files);
    writer.check('', 1, 'Empty');
    for (let p = 1; p <= 8; p++) {
      writer.check(String(p), p, 'Empty');
      writer.check('f', p, 'Filled 32');
    }
    writer.check('a', 8, '10000002251');
    const before = files.get('ledger');
    const reader = launch(3 - revision, files);
    reader.check('', 1, '10000000010');
    for (let p = 8; p > 0; p--) {
      const first = 10_000_000_010 + 320 * (p - 1) + Number(p === 8);
      reader.check(String(p), p, String(first));
      reader.check('q', p, String(first));
      reader.check('l', p, String(10_000_000_000 + 320 * p));
      for (let i = 0; i < 32; i++) {
        const sequence = 32 * (p - 1) + i + 1;
        const increment = Number(p === 8 && i === 0);
        assert.equal(reader.rows.readInt32LE(i * 16), sequence);
        assert.equal(reader.rows.readInt32LE(i * 16 + 4), 100 + sequence + increment);
        assert.equal(reader.rows.readBigInt64LE(i * 16 + 8), BigInt(10_000_000_000 + sequence * 10 + increment));
      }
    }
    assert.equal(files.get('ledger'), before);
    const readOnly = launch(revision, files, false);
    readOnly.check('', 1, '10000000010');
    readOnly.check('a', 1, '10000000011');
    readOnly.check('8', 1, 'Save first');
    assert.equal(files.get('ledger'), before);
  });
}
