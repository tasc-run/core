// SPDX-License-Identifier: MPL-2.0
// Exercise a real app update across frozen builds, using disposable flash only.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runDevice, inspect } from './console.mjs';
import { buildImage, cores } from './flash.mjs';

assert.equal(process.env.TASC_FROZEN, '1', 'Mount read-only builds before testing pages');
const folder = mkdtempSync(join(tmpdir(), 'tasc-pages-'));
const rust = readFileSync('/examples/ledger/dist/ledger.tasc');
const go = readFileSync('/examples/ledger/dist/ledger-go.tasc');
const bank = 16384, start = 0x220000 + 2 * bank * 2;
const slot = path => readFileSync(path).subarray(start, start + 2 * bank);
const balance = sequence => 10000000000 + 10 * sequence;

// Open the actual image with an independent SQLite engine. Check every
// column, including the 64-bit values and untouched rows on either side.
function check(path, edits, count = 256) {
  const bytes = slot(path);
  const copies = [bytes.subarray(0, bank), bytes.subarray(bank)].filter(b => !b.every(x => x === 255));
  assert.equal(copies.length, 1);
  const [file] = copies;
  assert.equal(file.readUInt16BE(16), 1024);
  const length = file.readUInt32BE(28) * 1024;
  assert.ok(length > 0 && length <= bank);
  const filename = join(folder, 'check.sqlite');
  writeFileSync(filename, file.subarray(0, length));
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
    const rows = db.prepare('SELECT * FROM entries ORDER BY position').all();
    assert.equal(rows.length, count);
    rows.forEach((row, i) => {
      const sequence = i + 1;
      const delta = edits.get(sequence) ?? 0;
      assert.deepEqual({ ...row }, { position: i, sequence, amount: 100 + sequence + delta,
        balance: balance(sequence) + delta });
    });
  } finally { db.close(); }
  return length;
}

async function test(core, lang, switchTo) {
  const path = join(folder, core + '-' + lang + '.bin');
  const edits = new Map();
  const guest = lang === 'rust' ? rust : go;
  const first = page => (page - 1) * 32 + 1;
  async function boot(target, action) {
    const layout = await buildImage(target);
    await runDevice(layout, path, async d => {
      async function key(c, expected, page) {
        const { event } = await d.snapshot('key-' + String(c).charCodeAt(0));
        assert.equal(event.ui.value, String(expected), 'key ' + c + ' page ' + page);
        assert.equal(event.ui.caption, 'Page ' + page + ' of 8');
      }
      async function measure(phase) {
        const log = (await d.snapshot('status')).output.join('\n');
        const free = Number(log.match(/Heap free: (\d+) bytes/)?.[1]);
        const line = log.split('\n').find(s => s.startsWith('SQLITE '));
        const values = Object.fromEntries([...line.matchAll(/([a-z_]+)=(\d+)/g)].map(([, k, v]) => [k, Number(v)]));
        const { opens, writes, used, peak, image, floor, stack, queries, page_reads, page_writes } = values;
        assert.ok(free > 0 && floor > 0 && stack > 0 && peak <= 65536 && image <= bank);
        assert.equal(used, 0);
        assert.equal(writes, page_writes);
        assert.equal((await d.snapshot('timer')).event.id, 'ledger');
        console.log('PAGES', JSON.stringify({ core: target, guest: action === 'update' ? 'go-update' : lang,
          phase, free, floor, stack, opens, writes, used, peak, image, queries, page_reads, page_writes }));
        return values;
      }
      async function verify(prefix = '') {
        const before = slot(path);
        const initial = await measure(prefix + 'restored');
        for (const p of [8, 1, 7, 3, 5, 2, 4, 6]) {
          const value = balance(first(p)) + (edits.get(first(p)) ?? 0);
          await key(p, value, p);
          await key('q', value, p);
          await key('l', balance(p * 32), p);
        }
        const end = await measure(prefix + 'queried');
        assert.equal(end.writes, initial.writes);
        assert.equal(end.queries - initial.queries, 16);
        assert.equal(end.page_reads - initial.page_reads, 7);
        assert.ok(before.equals(slot(path)), 'read-only navigation changed flash');
        assert.equal(check(path, edits), end.image);
      }
      async function change(page) {
        const sequence = first(page);
        const value = balance(sequence) + (edits.get(sequence) ?? 0);
        await key(page, value, page);
        await key('a', value + 1, page);
        edits.set(sequence, value + 1 - balance(sequence));
      }
      if (action === 'fill') {
        await d.manage('install', guest, inspect(guest).digest);
        await key('f', 'Filled 32', 1);
        await key(2, 'Save first', 1);
        assert.ok(slot(path).every(b => b === 255));
        assert.equal((await d.snapshot('event-write')).event.access, 'write');
        for (let p = 1; p <= 8; p++) {
          if (p > 1) {
            await key(p, 'Empty', p);
            await key('f', 'Filled 32', p);
          }
          const stats = await measure('fill-' + p);
          assert.equal(stats.image, check(path, edits, p * 32));
          assert.equal(stats.writes, p);
        }
        await change(8);
        await change(1);
        await change(4);
        const changed = await measure('edited');
        assert.equal(changed.writes, 11);
        assert.equal(changed.image, check(path, edits));
        if (process.env.TASC_DB_STRESS === '1') {
          for (let i = 1; i <= 100; i++) {
            await change((i * 3) % 8 + 1);
            if (i % 10 === 0) {
              const sample = await measure('edit-' + i);
              assert.equal(sample.writes, 11 + i);
              assert.equal(sample.image, check(path, edits));
            }
          }
        }
      } else {
        const original = slot(path);
        await d.manage('update', go, inspect(go).digest);
        assert.ok(original.equals(slot(path)));
        await verify('upgraded-');
        assert.equal((await d.snapshot('event-write')).event.access, 'write');
        await change(5);
        check(path, edits);
      }
      await d.snapshot('reboot');
      assert.equal((await d.manage('launch', 'ledger')).event.access, 'write');
      await verify();
      if (!switchTo || action === 'update') {
        await d.manage('remove', 'ledger');
        assert.ok(slot(path).every(b => b === 255));
      }
    });
    assert.ok(readFileSync(path).subarray(0x10000, 0x110000).equals(layout.image.subarray(0x10000, 0x110000)));
    console.log('PASS', target, action, action === 'update' ? 'go' : lang, '8 pages, 256 rows, restart, typed queries and independent integrity check');
  }
  await boot(core, 'fill');
  if (switchTo) await boot(switchTo, 'update');
}

try {
  for (const core of cores) {
    await test(core, 'rust', cores.find(other => other !== core));
    await test(core, 'go');
  }
} finally { rmSync(folder, { recursive: true, force: true }); }
