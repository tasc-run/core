// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { flashCounters } from './db-image.mjs';

export function checkContacts(directory, file, expected) {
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

export function controls(device, core) {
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
