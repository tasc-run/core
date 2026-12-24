// SPDX-License-Identifier: MPL-2.0
// The 64-window Ledger fixture runs only on disposable QEMU flash.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runDevice, inspect } from './console.mjs';
import { assertNoWrites, databaseAreas, flashCounters, readDatabase } from './db-image.mjs';
import { buildImage, cores } from './flash.mjs';

assert.equal(process.env.TASC_FROZEN, '1', 'Mount read-only builds before testing capacity');
const folder = mkdtempSync(join(tmpdir(), 'tasc-capacity-'));
const id = 'ledger-capacity', slot = 2;
const rust = readFileSync('/examples/ledger/capacity/dist/rust.tasc');
const go = readFileSync('/examples/ledger/capacity/dist/go.tasc');
const balance = sequence => 10_000_000_000 + sequence * 10;
const first = page => (page - 1) * 32 + 1;

// Check the reconstructed file with the host SQLite engine, independent of
// the guest's selections. Only the first entry on page 33 is ever edited.
function check(path, edits) {
  const file = readDatabase(path, slot);
  assert.ok(file.length > 16384 && file.length <= 65536);
  const filename = join(folder, 'capacity.sqlite');
  writeFileSync(filename, file);
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
    const rows = db.prepare('SELECT * FROM entries ORDER BY position').all();
    assert.equal(rows.length, 2048);
    rows.forEach((row, position) => {
      const sequence = position + 1;
      const delta = sequence === first(33) ? edits : 0;
      assert.deepEqual({ ...row }, { position, sequence, amount: 100 + sequence + delta,
        balance: balance(sequence) + delta });
    });
  } finally { db.close(); }
  return file.length;
}

async function test(core) {
  const layout = await buildImage(core);
  const path = join(folder, core + '.bin');
  await runDevice(layout, path, async d => {
    async function key(action, page, expected) {
      const { event } = await d.snapshot('key-' + action.charCodeAt(0));
      assert.equal(event.ui.caption, 'Page ' + String(page).padStart(2, '0'));
      assert.equal(event.ui.value, String(expected), action + ' on page ' + page);
    }
    async function measure(phase) {
      const log = (await d.snapshot('status')).output.join('\n');
      const free = Number(log.match(/Heap free: (\d+) bytes/)?.[1]);
      const line = log.split('\n').find(s => s.startsWith('SQLITE '));
      const counters = flashCounters(line);
      const values = Object.fromEntries([...line.matchAll(/([a-z_]+)=(\d+)/g)].map(([, k, v]) => [k, Number(v)]));
      const { writes, used, peak, image, floor, stack, queries } = values;
      assert.ok(free > 0 && floor > 0 && stack > 0 && peak <= 65536 && image <= 65536);
      assert.equal(used, 0);
      assert.equal((await d.snapshot('timer')).event.id, id);
      console.log('CAPACITY', JSON.stringify({ core, phase, free, floor, stack, writes, used, peak, image, queries, ...counters }));
      return values;
    }
    async function verify(phase, edits) {
      const before = databaseAreas(path, slot);
      const initial = await measure(phase);
      for (const [action, page] of [['1', 1], ['2', 33], ['3', 64]]) {
        await key(action, page, balance(first(page)) + (page === 33 ? edits : 0));
        await key('l', page, balance(page * 32));
      }
      const after = await measure(phase + '-queried');
      assertNoWrites(initial, after);
      assert.equal(after.queries - initial.queries, 6);
      assert.ok(before.equals(databaseAreas(path, slot)));
      assert.equal(check(path, edits), after.image);
    }
    await d.manage('install', rust, inspect(rust).digest);
    for (let page = 1; page <= 64; page++) {
      await key('f', page, balance(first(page)));
      if (page === 1) assert.equal((await d.snapshot('event-write')).event.access, 'write');
      if (page === 1 || page % 16 === 0) {
        const sample = await measure('fill-' + page);
        assert.equal(sample.writes, page);
        assert.equal(sample.image, readDatabase(path, slot).length);
      }
    }
    check(path, 0);
    const snapshot = databaseAreas(path, slot);
    await d.manage('update', go, inspect(go).digest);
    assert.ok(snapshot.equals(databaseAreas(path, slot)));
    await verify('updated', 0);
    assert.equal((await d.snapshot('event-write')).event.access, 'write');
    const base = balance(first(33));
    await key('2', 33, base);
    const start = await measure('before-edits');
    // 32 edits dirty at least the SQLite header and a leaf each. Even a
    // freshly packed 96-block zone must rotate when the live file is >32 KiB.
    for (let i = 1; i <= 32; i++) {
      await key('a', 33, base + i);
      if (i === 1 || i % 8 === 0) {
        const sample = await measure('edit-' + i);
        assert.equal(sample.writes - start.writes, i);
        assert.equal(check(path, i), sample.image);
        if (i === 32) {
          assert.ok(sample.rotations > start.rotations, 'Expected a full zone rotation during updates');
          assert.ok(sample.programmed - start.programmed < 32 * start.image, 'Expected fewer programmed bytes than full snapshots');
        }
      }
    }
    await d.snapshot('reboot');
    assert.equal((await d.manage('launch', id)).event.access, 'write');
    await verify('restored', 32);
    await d.manage('remove', id);
    assert.ok(databaseAreas(path, slot).every(b => b === 255));
  });
  assert.ok(readFileSync(path).subarray(0x10000, 0x110000).equals(layout.image.subarray(0x10000, 0x110000)));
  console.log('PASS', core, '64 pages, 2048 rows, Rust to Go, rotation, restart, queries, integrity, removal');
}

try {
  for (const core of cores) await test(core);
} finally { rmSync(folder, { recursive: true, force: true }); }
