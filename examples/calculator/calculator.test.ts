// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parsePackage } from '../../firmware/apps/package.ts';
import { queryHost } from '../../simulator/core/query.ts';
import { compileSchema } from '../../sdk/sqlite.ts';
import { compileUI } from '../../sdk/tsx.ts';

const read = (file: string) => readFileSync(new URL(file, import.meta.url));
const layout = compileUI(read('ui.tsx').toString());
const schema = compileSchema(read('sqlite.json').toString());
const manifest = JSON.parse(read('app.json').toString());
const actions = 'CB~/789*456-123+0.%=';
const releases = ['calculator', 'calculator-go'];

// Only execute the local examples and migration fixture. Inspection never runs code.
function load(name: string, restored?: Buffer, queryFails = () => false) {
  const { manifest: actual, wasm } = parsePackage(read('dist/' + name + '.tasc'));
  const legacy = name.startsWith('legacy/');
  const revision = legacy ? (name.endsWith('-v4') ? 4 : 2) : releases.indexOf(name) + 5;
  assert.deepEqual(actual, { ...manifest, revision });
  const module = new WebAssembly.Module(wasm);
  assert.deepEqual(WebAssembly.Module.imports(module), legacy ? [] : [{ module: 'tasc', name: 'query', kind: 'function' }]);
  type Guest = {
    memory: WebAssembly.Memory;
    _initialize?(): void;
    tasc_event(event: number, key: number, state: number): number;
    tasc_view(state: number, field: number): number;
    tasc_ui(): number;
    tasc_sqlite(): number;
    tasc_data(): number;
    tasc_clipboard(): number;
  };
  let guest: Guest;
  const host = queryHost(() => guest);
  const query = (...args: Parameters<typeof host>) => queryFails() ? -1 : host(...args);
  guest = new WebAssembly.Instance(module, { tasc: { query } }).exports as unknown as Guest;
  guest._initialize?.();
  const memory = Buffer.from(guest.memory.buffer);
  assert.equal(memory.length, 65536);
  function event(kind: number, key = 0) {
    // The guest uses its private byte buffer instead of the legacy saved word.
    assert.equal(guest.tasc_event(kind, key, kind === 0 ? 123 : 0), 0);
  }
  const offset = guest.tasc_data(), clip = guest.tasc_clipboard();
  const data = memory.subarray(offset, offset + 512);
  const clipboard = memory.subarray(clip, clip + 32);
  assert.ok(offset > 0 && clip > 0 && (offset + 512 <= clip || clip + 32 <= offset));
  assert.equal(data.length, 512);
  assert.equal(clipboard.length, 32);
  assert.ok(data.every(byte => byte === 0));
  data.set(restored ?? []);
  event(0);
  const position = guest.tasc_ui();
  assert.ok(memory.subarray(position, position + layout.length).equals(layout));
  if (revision === 2) assert.equal(guest.tasc_sqlite, undefined);
  else {
    const ptr = guest.tasc_sqlite();
    const { table, rows, columns } = JSON.parse(read('sqlite.json').toString()).tables[0];
    const expected = legacy ? compileSchema(JSON.stringify({ table, rows, columns })) : schema;
    assert.deepEqual(memory.subarray(ptr, ptr + 164), expected.bytes);
    for (const [other, size] of [[offset, 512], [position, 144], [clip, 32]])
      assert.ok(ptr + 164 <= other || ptr >= other + size);
  }
  function field(id: number, limit: number) {
    const start = guest.tasc_view(0, id);
    const end = memory.indexOf(0, start);
    assert.ok(start > 0 && end >= start && end - start <= limit);
    const text = memory.toString('latin1', start, end);
    assert.match(text, /^[ -~]*$/);
    return text;
  }
  function press(keys: string) {
    for (const key of keys) event(7, key.charCodeAt(0));
    return { value: field(3, 16), caption: field(4, 20) };
  }
  function copy() {
    clipboard.fill(0x20);
    event(12);
    const end = clipboard.indexOf(0);
    assert.ok(end >= 0 && clipboard.subarray(end).every(byte => byte === 0));
    return clipboard.toString('latin1', 0, end);
  }
  function paste(value: string) {
    clipboard.fill(0).set(Buffer.from(value, 'latin1'));
    event(13);
    return press('');
  }
  return { press, event, data, copy, paste };
}

for (const fixture of ['legacy/calculator-go', 'legacy/calculator-go-v4']) {
  test('SQL2 reads signed millionths from ' + fixture + ' without counting past results', () => {
    const legacy = load(fixture);
    const sequence = '6*7=C1-2=C7/3=C12.5%';
    legacy.press(sequence);
    assert.equal(schema.stride, 25);
    assert.equal(schema.rows, 10);
    for (const release of releases) {
      const app = load(release);
      app.press(sequence);
      assert.deepEqual(app.data.subarray(0, 250), legacy.data.subarray(0, 250));
      assert.equal(app.data.readInt32LE(250), 4);
      assert.ok(app.data.subarray(254).every(b => b === 0));
      const upgraded = load(release, legacy.data);
      for (const expected of ['0.125', '2.333333', '-1', '42']) {
        upgraded.event(8);
        assert.equal(upgraded.press('').value, expected);
      }
      assert.equal(upgraded.data.readInt32LE(250), 0);
      upgraded.press('C9+1=');
      assert.equal(upgraded.data.readInt32LE(250), 1);
    }
  });
}

const cases = [
  ['6*7=', '42'], ['1+2*3=', '9'], ['9+-2=', '7'], ['5+7=3', '3'],
  ['.1+.2=', '0.3'], ['3.50B', '3.5'], ['..5.6', '0.56'], ['.1234567', '0.123456'],
  ['~.25*4=', '-1'], ['5-~3=', '8'], ['~0=', '0'], ['1.20~~', '1.20'],
  ['~9B', '0'], ['5+B', '5'], ['3+2C', '0'], ['99+3=+4=', '106'],
  ['10%', '0.1'], ['200+15%=', '230'], ['200-10%=', '180'], ['120*25%=', '30'],
  ['1/3=', '0.333333'], ['~2/3=', '-0.666667'], ['.000001/2=', '0.000001'],
  ['.000001*~.5=', '-0.000001'], ['1/0=', 'Error'], ['6/0=4+3=', '7'],
  ['99999999.999999~', '-99999999.999999'], ['99999999.999999*1=', '99999999.999999'],
  ['99999999.999999+.000001=', 'Error'], ['99999999/0.000001=', 'Error'],
  ['99999999*99999999=', 'Error'], ['100000000', 'Error'], ['123456789C7', '7'],
];

for (const name of releases) {
  test(name + ' matches the TSX grid and handles editing, chaining, rounding and recovery', () => {
    const { press, event } = load(name);
    assert.equal(layout[4], 4);
    assert.equal(layout[5], actions.length);
    for (const [i, key] of [...actions].entries()) assert.equal(layout[24 + i * 6], key.charCodeAt(0));
    for (const [keys, expected] of cases) assert.equal(press('C' + keys).value, expected, keys);
    assert.deepEqual(press('C9/'), { value: '9', caption: '9 /' });
    assert.deepEqual(press('0='), { value: 'Error', caption: 'Division by zero' });
    assert.equal(press('99999999+1=').caption, 'Out of range');
    assert.equal(press('C8*8=').value, '64');
    event(6);
    assert.equal(press('').value, '64');
    event(0);
    assert.deepEqual(press(''), { value: '0', caption: '' });
  });
}

// Independent full-precision oracle for signed decimal arithmetic.
const scale = 1_000_000n;
function decimal(n: bigint) {
  const magnitude = n < 0 ? -n : n;
  if (magnitude >= 100_000_000n * scale) return 'Error';
  const fraction = String(magnitude % scale).padStart(6, '0').replace(/0+$/, '');
  return (n < 0 ? '-' : '') + String(magnitude / scale) + (fraction ? '.' + fraction : '');
}
function divide(a: bigint, b: bigint) {
  const x = a < 0 ? -a : a;
  const y = b < 0 ? -b : b;
  const magnitude = (x + y / 2n) / y;
  return (a < 0) !== (b < 0) ? -magnitude : magnitude;
}

test('Rust and TinyGo guests agree with independent 64-bit overflow and rounding vectors', () => {
  const apps = releases.map(name => load(name));
  let seed = 0x74617363;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return BigInt(seed - 0x80000000);
  }
  for (let i = 0; i < 128; i++) {
    const a = random() * (i % 2 ? 41001n : 1n);
    const b = random() * (i % 3 ? 1n : 30017n) / (i % 4 === 1 ? 2500n : 1n) || 1n;
    const answers = { '+': a + b, '-': a - b, '*': divide(a * b, scale), '/': divide(a * scale, b) };
    for (const [op, expected] of Object.entries(answers)) {
      const keys = 'C' + decimal(a).replace('-', '~') + op + decimal(b).replace('-', '~') + '=';
      for (const app of apps) assert.equal(app.press(keys).value, decimal(expected), keys);
    }
  }
});

test('both releases stay in sync during arbitrary key sequences', () => {
  const [rust, go] = releases.map(name => load(name));
  let seed = 0x54415343;
  for (let i = 0; i < 4096; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const key = actions[seed % actions.length];
    assert.deepEqual(rust.press(key), go.press(key), 'step ' + i);
  }
});

for (const name of releases) {
  test(name + ' retries failed history queries without losing cursor, calculation or records', () => {
    let fail = false;
    const { data, press, event } = load(name, undefined, () => fail);
    press('6*7=C1+2=C9-4');
    const saved = Buffer.from(data);
    function retry(kind: number, before: string, value: string, caption: string) {
      fail = true;
      event(kind);
      assert.deepEqual(press(''), { value: before, caption: 'History unavailable' });
      assert.deepEqual(data, saved);
      fail = false;
      event(kind);
      assert.deepEqual(press(''), { value, caption });
      assert.deepEqual(data, saved);
    }
    retry(8, '4', '3', '1 + 2');
    retry(8, '3', '42', '6 * 7');
    retry(9, '42', '3', '1 + 2');
    retry(10, '3', '3', '9 -');
    assert.equal(press('=').value, '6');
  });

  test(name + ' saves completed operations, browses without replacing an operand and recalls on request', () => {
    const { data, press, event, copy } = load(name);
    event(8);
    assert.deepEqual(press(''), { value: '0', caption: 'No history' });
    event(9);
    press('6*7=C1/0=C9+-2');
    assert.equal(data[0], '*'.charCodeAt(0));
    assert.equal(data.readBigInt64LE(1), 6n * scale);
    assert.equal(data.readBigInt64LE(9), 7n * scale);
    assert.equal(data.readBigInt64LE(17), 42n * scale);
    assert.ok(data.subarray(25, 250).every(b => b === 0));
    assert.equal(data.readInt32LE(250), 1);
    assert.ok(data.subarray(254).every(b => b === 0));
    const saved = Buffer.from(data);
    event(8);
    assert.deepEqual(press(''), { value: '42', caption: '6 * 7' });
    assert.equal(copy(), '42');
    event(9);
    assert.deepEqual(press(''), { value: '2', caption: '9 -' });
    event(8);
    event(10);
    assert.deepEqual(press(''), { value: '42', caption: '9 -' });
    assert.deepEqual(data, saved);
    assert.equal(press('=').value, '-33');
    event(8);
    assert.deepEqual(press(''), { value: '-33', caption: '9 - 42' });
    event(8);
    assert.equal(press('').caption, '6 * 7');
    event(11);
    assert.deepEqual(press(''), { value: '-33', caption: 'Result' });
    assert.ok(data.every(b => b === 0));
    event(8);
    assert.equal(press('').caption, 'No history');
    assert.equal(press('+1=').value, '-32');
  });

  test(name + ' validates clipboard decimals atomically and never copies a stale result on error', () => {
    const { press, paste, copy, data } = load(name);
    const pending = press('3+21');
    for (const bad of ['', '-', '+.', '.', ' 4', '3,2.', '1e4', '1+2', '1\0x', '9'.repeat(32),
      '999999999', '0.0000001', '12345678.1234567', '--6']) {
      assert.deepEqual(paste(bad), pending, bad);
    }
    assert.ok(data.every(b => b === 0));
    assert.equal(paste('-,5').value, '-0.5');
    assert.equal(press('=').value, '2.5');
    assert.equal(copy(), '2.5');
    assert.equal(paste('-99999999.999999').value, '-99999999.999999');
    assert.equal(copy(), '-99999999.999999');
    assert.equal(paste('+00000001.25').value, '1.25');
    assert.equal(paste('1.').value, '1');
    assert.equal(press('/0=').value, 'Error');
    assert.equal(copy(), '');
    assert.equal(paste('0,000001').value, '0.000001');
  });

  test(name + ' restores ten newest records in the other guest and rejects corrupt entries', () => {
    const source = load(name);
    for (let n = 1; n <= 12; n++) source.press('C' + n + '+1=');
    const other = releases.find(other => other !== name)!;
    const target = load(other, source.data);
    assert.equal(target.data.readInt32LE(250), 12);
    assert.deepEqual(target.press(''), { value: '0', caption: '' });
    for (let n = 12; n >= 3; n--) {
      target.event(8);
      assert.deepEqual(target.press(''), { value: String(n + 1), caption: n + ' + 1' });
    }
    target.event(8);
    assert.equal(target.press('').caption, '3 + 1');
    target.event(9);
    assert.equal(target.press('').caption, '4 + 1');
    target.press('C.2+1.6*2=');
    assert.equal(target.data.readInt32LE(250), 14);
    target.event(8);
    assert.equal(target.press('').caption, '1.8 * 2');
    target.event(8);
    assert.equal(target.press('').caption, '0.2 + 1.6');
    target.press('C10%');
    target.event(8);
    assert.deepEqual(target.press(''), { value: '0.1', caption: '10%' });
    target.press('C99999999.999999-99999999.999998=');
    target.event(8);
    assert.deepEqual(target.press(''), { value: '0.000001', caption: '9999999> - 99999999>' });
    target.data.writeBigInt64LE(-(1n << 63n), 17);
    const corrupt = load(name, target.data);
    corrupt.event(8);
    assert.equal(corrupt.press('').caption, 'No history');
    corrupt.event(10);
    corrupt.data.writeInt32LE(0x7fffffff, 250);
    assert.equal(corrupt.press('C2+3=').value, '5');
    assert.equal(corrupt.data.readInt32LE(250), 0x7fffffff);
    corrupt.event(11);
    assert.ok(corrupt.data.every(byte => byte === 0));
  });
}
