// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createPackage, parsePackage } from '../../firmware/apps/package.ts';
import { serviceBindings } from '../../sdk/services.ts';

const minute = (date: string) => Date.parse(date.replace(' ', 'T') + ':00Z') / 60000;
type App = 'calendar' | 'tasks' | 'clock';
const read = (app: App, file: string) => readFileSync(new URL('../' + app + '/' + file, import.meta.url));

function open(app: App) {
  const { manifest, wasm } = parsePackage(read(app, 'dist/' + app + '.tasc'));
  assert.deepEqual(manifest, JSON.parse(read(app, 'app.json').toString()));
  const module = new WebAssembly.Module(wasm);
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  const guest = new WebAssembly.Instance(module).exports as unknown as {
    memory: WebAssembly.Memory;
    tasc_service_kind(): number;
    tasc_services(): number;
    tasc_step_service(action: number): number;
    tasc_event(action: number, key: number, state: number): number;
    tasc_view(state: number, field: number): number;
  };
  assert.equal(guest.memory.buffer.byteLength, 65536);
  assert.equal(guest.tasc_service_kind(), { calendar: 1, clock: 2, tasks: 3 }[app]);
  assert.equal(guest.tasc_event(7, 88, 42), 42);
  assert.equal(Buffer.from(guest.memory.buffer, guest.tasc_view(0, 3), 11).toString(), 'Update Core');
  const bytes = Buffer.from(guest.memory.buffer, guest.tasc_services(), 4096);
  const local = minute('2028-02-29 13:15');
  bytes.writeUInt32LE(local - 60, 0);
  bytes.writeUInt32LE(local, 4);
  bytes[16] = 7;
  const lines = Array<string>(12);
  function step(action: number, text = '', result = 0, slot = 0) {
    bytes.fill(0, 20, 100);
    bytes.write(text, 20, 79);
    bytes[17] = result;
    bytes[18] = slot;
    const before = bytes.subarray(0, 3200).slice();
    const snapshot = Buffer.from(before);
    const op = guest.tasc_step_service(action);
    assert.deepEqual(before, snapshot);
    for (let i = 0; i < 12; ++i) {
      const row = bytes.subarray(3328 + 64 * i, 3392 + 64 * i);
      const n = row.indexOf(0);
      assert.ok(n >= 0);
      assert.ok(row.subarray(n).every(b => b === 0));
      lines[i] = new TextDecoder('utf-8', { fatal: true }).decode(row.subarray(0, n));
      assert.ok([...lines[i]].length <= (i === 0 ? 19 : i <= 8 ? 23 : 7), lines[i]);
    }
    return op;
  }
  function show(...actions: (number | string)[]) {
    for (const action of actions) {
      assert.equal(typeof action === 'string' ? step(8, action) : step(action), 0);
    }
  }
  function accept(slot: number) {
    bytes.copy(bytes, 128 + (slot - 1) * 96, 3200, 3296);
    assert.equal(step(0, '', 1, slot), 0);
  }
  show(1);
  return { bytes, lines, step, show, accept, local };
}

test('service manifests are opt-in and an incomplete service export group is rejected', () => {
  for (const invalid of [{ kind: 1 }, { kind: 'notes' }, { kind: 'clock', all: true }, null]) {
    assert.throws(() => serviceBindings(invalid, 'rust'), /services.json/);
  }
  for (const language of ['rust', 'go'] as const) {
    const source = serviceBindings({ kind: 'tasks' }, language);
    for (const name of ['tasc_service_kind', 'tasc_services', 'tasc_step_service']) assert.ok(source.includes(name));
  }
  const { manifest, wasm } = parsePackage(read('calendar', 'dist/calendar.tasc'));
  assert.throws(() => createPackage({ ...manifest, permissions: ['data.read'] }, wasm), /Service apps require/);
  for (const name of ['tasc_service_kind', 'tasc_services', 'tasc_step_service']) {
    const invalid = Buffer.from(wasm);
    invalid[invalid.indexOf(name)] = 120;
    assert.ok(WebAssembly.validate(invalid));
    assert.throws(() => createPackage(manifest, invalid), /Unexpected WebAssembly export/);
  }
});

test('Calendar validates local dates and times, changes repeat, handles failed writes and edits Unicode', () => {
  const { bytes, lines, show, step, accept } = open('calendar');
  assert.equal(lines[0], 'Calendar');
  assert.equal(lines[1], '02/29/2028 13:15');
  show(2, 'Caffè ☕', 9, '🌐', 3, '20270229', 3);
  assert.match(lines[8], /Invalid date/);
  show(9, 9, 9, 9, 9, '80229', 3, '2460', 3);
  assert.match(lines[8], /Invalid date/);
  show(9, 9, 9, 9, '2359', 3, 4, 3, 4, 4, 4);
  assert.equal(step(3), 1);
  assert.equal(bytes.readUInt32LE(3200), minute('2028-02-29 23:59'));
  assert.deepEqual([...bytes.subarray(3204, 3208)], [1, 10, 0, 3]);
  assert.equal(bytes.subarray(3208, 3288).toString().replace(/\0+$/, ''), 'Caffè 🌐');
  assert.equal(bytes[3296], 0);
  for (const [result, message] of ['Permission denied', 'Storage full', 'Invalid date or value', 'Storage error'].entries()) {
    assert.equal(step(0, '', result + 2), 0);
    assert.equal(lines[8], message);
    assert.equal(step(3), 1);
  }
  accept(32);
  assert.match(lines[2], /Caffè 🌐/);
  show(3, 2, 'Riunione', 3, 3, 3, 3);
  assert.equal(step(3), 1);
  assert.equal(bytes[3296], 32);
  accept(32);
  show(3);
  assert.equal(lines[1], 'Riunione');
  assert.equal(step(3), 1);
  assert.equal(bytes[3206], 1);
  accept(32);
  show(3, 4, 7, 4);
  assert.equal(step(3), 2);
  assert.equal(bytes[3296], 32);
  accept(32);
  assert.equal(lines[3], 'No appointments');
  assert.equal(step(7), 3);
});

test('Calendar displays a leap month and navigable weeks, respects locale and read permission', () => {
  const { bytes, lines, show, step, accept } = open('calendar');
  bytes.set([1, 1, 1, 1], 12);
  show(2, 'Visita', 3, 3, 3, 3);
  assert.equal(step(3), 1);
  accept(1);
  assert.equal(lines[0], 'Calendario');
  assert.equal(lines[1], '29/02/2028 01:15 PM');
  show(4);
  assert.match(lines[1], /^Do Lu/);
  assert.match(lines.join(' '), /29\*/);
  show(10);
  assert.match(lines[0], /29\/03\/2028/);
  show(11, 4);
  assert.match(lines[3], /Visita/);
  show(10);
  assert.doesNotMatch(lines.join(' '), /Visita/);
  show(11, 4, 2, 'Nascosto');
  bytes[16] = 0;
  show(0);
  assert.match(lines[2], /negata/);
  assert.doesNotMatch(lines.join(' '), /Visita|Nascosto/);
});

test('Tasks persist a checklist, allow undated and scheduled items, and sort by deadline', () => {
  const { bytes, lines, show, step, accept, local } = open('tasks');
  show(2, 'Spesa', 3);
  assert.equal(step(2), 1);
  assert.equal(bytes.readUInt32LE(3200), 0);
  assert.deepEqual([...bytes.subarray(3204, 3208)], [3, 255, 0, 0]);
  accept(1);
  assert.equal(step(4), 1);
  accept(1);
  assert.match(lines[2], /\[x\]Spesa/);
  show(2, 'Consegna', 3, 3, 3, 3);
  assert.equal(step(3), 1);
  assert.equal(bytes.readUInt32LE(3200), local + 5);
  accept(2);
  assert.match(lines[2], /Consegna/);
  assert.match(lines[4], /Spesa/);
  show(6, 3);
  assert.equal(step(3), 1);
  assert.equal(bytes[3206], 0);
  assert.equal(bytes[3296], 1);
});

test('Clock keeps multiple alarms, pauses the stopwatch, schedules a timer and shows day offsets', () => {
  const { bytes, lines, show, step, accept, local } = open('clock');
  for (let i = 1; i <= 2; i++) {
    show(2, 'Alarm ' + i, 3, 3, 3, 3, 4);
    assert.equal(step(3), 1);
    assert.equal(bytes[3204], 2);
    assert.equal(bytes[3207], 1);
    accept(i);
  }
  assert.match(lines[2], /Alarm 1/);
  assert.match(lines[4], /Alarm 2/);
  show(4, 3);
  bytes.writeUInt32LE(3671, 8);
  show(0);
  assert.equal(lines[3], '01:01:11');
  show(3);
  bytes.writeUInt32LE(9999, 8);
  show(0);
  assert.equal(lines[3], '01:01:11');
  show(2, 4, '0', 3);
  assert.match(lines[8], /Invalid/);
  show(9, '15');
  assert.equal(step(3), 1);
  assert.equal(bytes[3204], 4);
  assert.equal(bytes.readUInt32LE(3200), local + 15);
  accept(3);
  bytes.writeUInt32LE(local + 1440, 116);
  show(4, 4, 4);
  assert.match(lines[5], /Sydney +13:15 \+1/);
});

test('boundary titles wrap on codepoints and a full descending agenda remains navigable', () => {
  const { bytes, lines, show, step, accept, local } = open('calendar');
  const title = '🏔'.repeat(19) + 'abc';
  show(2, title, 'x');
  assert.match(lines[8], /Check title/);
  assert.equal(lines.slice(1, 5).join(''), title);
  show(3, 3, 3, 3);
  assert.equal(step(3), 1);
  accept(1);
  for (let i = 1; i < 32; i++) {
    const off = 128 + i * 96;
    bytes.writeUInt32LE(local - i, off);
    bytes[off + 4] = 1;
    bytes.write('Appointment ' + i, off + 8);
  }
  show(1);
  assert.match(lines[2], /Appointment 31/);
  show(5, 3);
  assert.equal(lines.slice(1, 5).join(''), title);
});
