// SPDX-License-Identifier: MPL-2.0
// Only synthetic contacts on disposable QEMU devices. No monitor flash is opened.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inspect, runDevice } from './console.mjs';
import { buildImage, cores } from './flash.mjs';
import { databaseAreas, readDatabase, assertNoWrites, flashCounters } from './db-image.mjs';

assert.equal(process.env.TASC_FROZEN, '1', 'Run on frozen builds');
const count = process.env.TASC_DB_STRESS === '1' ? 64 : 17;
const directory = mkdtempSync(join(tmpdir(), 'tasc-contacts-'));
const rust = readFileSync('/examples/contacts/dist/contacts.tasc');
const go = readFileSync('/examples/contacts/dist/contacts-go.tasc');
const slot = 2;
const digits = n => String(n).padStart(2, '0');

function check(path, expected) {
  const file = readDatabase(path, slot);
  const target = join(directory, 'directory.sqlite');
  writeFileSync(target, file);
  const db = new DatabaseSync(target, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
    const query = db.prepare('SELECT * FROM people ORDER BY position');
    query.setReadBigInts(true);
    const rows = query.all();
    assert.equal(rows.length, expected.filter(Boolean).length);
    for (const { position, n0, n1, p0, p1 } of rows) {
      const row = Buffer.alloc(32);
      [n0, n1, p0, p1].forEach((value, i) => row.writeBigInt64LE(value, i * 8));
      const [name, phone] = expected[Number(position)];
      const bytes = Buffer.alloc(32);
      bytes.write(name);
      bytes.write(phone, 16);
      assert.ok(row.equals(bytes), 'Unexpected contact bytes at slot ' + position);
    }
  } finally { db.close(); }
  return file.length;
}

function controls(device, core) {
  function checkFrame(state, caption, value) {
    assert.equal(state.event?.id, 'contacts');
    assert.equal(state.event.error, false);
    const ui = state.event.ui;
    assert.equal(ui.title, 'Contacts');
    if (caption !== undefined) assert.equal(ui.caption, caption);
    if (value !== undefined) assert.equal(ui.value, value);
  }
  async function press(action, caption, value) {
    checkFrame(await device.snapshot('key-' + action.charCodeAt(0)), caption, value);
  }
  async function type(text, caption, value) {
    checkFrame(await device.snapshot('paste', text), caption, value);
  }
  async function add(name, phone, label) {
    await press('N', 'Name / OK next', '_');
    await type(name);
    await press('K', 'Phone / OK save', '_');
    await type(phone);
    await press('K', label, label === 'Directory full' ? '64 contacts' : phone);
  }
  async function measure(phase) {
    const report = (await device.snapshot('status')).output.join('\n');
    const free = Number(report.match(/Heap free: (\d+) bytes/)?.[1]);
    const line = report.split('\n').find(s => s.startsWith('SQLITE '));
    const metrics = Object.fromEntries([...line.matchAll(/([a-z_]+)=(\d+)/g)].map(([, k, v]) => [k, Number(v)]));
    const {writes, used, peak, image, floor, stack, page_reads} = metrics;
    assert.equal(used, 0);
    assert.ok(free > 0 && floor > 0 && stack > 0 && peak <= 65536 && image <= 65536);
    checkFrame(await device.snapshot('timer'));
    console.log('CONTACTS', JSON.stringify({core, phase, free, floor, stack, writes, used, peak, image, page_reads, ...flashCounters(line)}));
    return metrics;
  }
  return { press, type, add, measure, checkFrame };
}

async function test(core) {
  const path = join(directory, core + '.bin');
  const layout = await buildImage(core);
  const expected = [];
  await runDevice(layout, path, async d => {
    const { press, type, add, measure, checkFrame } = controls(d, core);
    const installed = await d.manage('install', rust, inspect(rust).digest);
    checkFrame(installed, 'No contacts', 'New to start');
    assert.equal(installed.event.access, 'read');
    for (let n = 1; n <= count; n++) {
      const name = 'Person ' + digits(n), phone = '+4400000000' + digits(n);
      await add(name, phone, '#' + digits(n) + ' ' + name);
      expected.push([name, phone]);
      if (n === 1) {
        assert.ok(databaseAreas(path, slot).every(b => b === 255));
        assert.equal((await d.snapshot('event-write')).event.access, 'write');
      }
      if ([1, 16, 17, 32, 48, 64].includes(n)) {
        const sample = await measure('fill-' + n);
        assert.equal(sample.writes, n);
        assert.equal(sample.image, check(path, expected));
      }
    }
    const before = databaseAreas(path, slot);
    if (count === 64) await add('Overflow', '999', 'Directory full');
    const start = await measure('before-find');
    await press('F');
    await type('sOn ' + digits(count));
    await press('K', '*' + digits(count) + ' Person ' + digits(count), expected[count-1][1]);
    await press('>', '*' + digits(count) + ' Person ' + digits(count));
    await press('F');
    await type('not in directory');
    await press('K', 'Find / no matches');
    await press('X');
    await press('>', '#01 Person 01');
    await press('E');
    await press('B');
    await press('X', '#01 Person 01');
    assertNoWrites(start, await measure('after-find'));
    assert.ok(before.equals(databaseAreas(path, slot)));
    const updated = await d.manage('update', go, inspect(go).digest);
    assert.equal(updated.event.access, 'read');
    checkFrame(updated, '#01 Person 01');
    assert.ok(before.equals(databaseAreas(path, slot)));
    assert.equal((await d.snapshot('event-write')).event.access, 'write');
    await press('F');
    await type(expected[16][1]);
    await press('K', '*17 Person 17');
    await press('E');
    await type(' Jr');
    await press('K');
    await press('B');
    await type('9');
    expected[16] = ['Person 17 Jr', expected[16][1].slice(0, -1) + '9'];
    await press('K', '#17 Person 17 Jr', expected[16][1]);
    assert.equal((await d.snapshot('copy')).clipboard, expected[16][1]);
    assert.equal((await measure('updated')).image, check(path, expected));
    await d.snapshot('reboot');
    assert.equal((await d.manage('launch', 'contacts')).event.access, 'write');
    await press('F');
    await type('jr');
    await press('K', '*17 Person 17 Jr', expected[16][1]);
    await press('D', 'Delete? OK / Esc');
    await press('X', '#17 Person 17 Jr');
    check(path, expected);
    await press('D');
    await press('K', 'Removed');
    expected[16] = null;
    check(path, expected);
    await add('Replacement', '0123456789', '#17 Replacement');
    expected[16] = ['Replacement', '0123456789'];
    check(path, expected);
    await measure('reused');
  });
  const other = await buildImage(cores.find(name => name !== core));
  await runDevice(other, path, async d => {
    const {checkFrame, press, type, measure} = controls(d, other.core);
    checkFrame(await d.manage('launch', 'contacts'), '#01 Person 01');
    const before = databaseAreas(path, slot);
    await press('F');
    await type('REPLACE');
    await press('K', '*17 Replacement', '0123456789');
    const restored = await measure('restored-from-' + core);
    assert.equal(restored.writes, 0);
    assert.ok(before.equals(databaseAreas(path, slot)));
    assert.equal(check(path, expected), restored.image);
    await d.manage('remove', 'contacts');
    assert.ok(databaseAreas(path, slot).every(b => b === 255));
  });
  assert.ok(readFileSync(path).subarray(0x10000, 0x110000).equals(other.image.subarray(0x10000, 0x110000)));
  console.log('PASS', core, 'Contacts', count, 'rows, search, update, edit, copy, restart, deletion, reuse, cross-core integrity and removal');
}
try {
  for (const core of cores) await test(core);
} finally { rmSync(directory, { recursive: true, force: true }); }
