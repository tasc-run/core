// SPDX-License-Identifier: MPL-2.0
// Run inside the firmware container with frozen builds and /examples mounted.
// SQLite reads below use an independent host engine and a copy of the actual
// emulated flash, never the application's own view or the monitor's data.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createPackage, parsePackage } from '/project/apps/package.ts';
import { runDevice } from './console.mjs';
import { buildImage, cores } from './flash.mjs';

assert.equal(process.env.TASC_FROZEN, '1', 'Run with TASC_FROZEN=1 and read-only builds');
const id = 'calculator';
const bankSize = 0x4000;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const folder = mkdtempSync(join(tmpdir(), 'tasc-sqlite-'));

function release(file, revision) {
  const bytes = readFileSync('/examples/calculator/dist/' + file);
  const pkg = parsePackage(bytes);
  assert.equal(pkg.manifest.id, id);
  assert.equal(pkg.manifest.revision, revision);
  assert.deepEqual(pkg.manifest.permissions, ['data.read', 'data.write']);
  return { ...pkg, bytes };
}

function slotBytes(path, slot) {
  const start = 0x220000 + slot * 2 * bankSize;
  const bytes = readFileSync(path).subarray(start, start + 2 * bankSize);
  assert.equal(bytes.length, 2 * bankSize);
  return bytes;
}

function erased(path, slot) {
  assert.ok(slotBytes(path, slot).every(b => b === 0xff), 'DB slot ' + slot + ' still contains data');
}

function inspectHistory(path, slot, expected) {
  const bytes = slotBytes(path, slot);
  const banks = [bytes.subarray(0, bankSize), bytes.subarray(bankSize)].filter(bank => !bank.every(b => b === 0xff));
  assert.equal(banks.length, 1, 'Expected exactly one committed database in slot ' + slot);
  const [bank] = banks;
  assert.equal(bank.toString('ascii', 0, 16), 'SQLite format 3\0');
  const pageSize = bank.readUInt16BE(16);
  const size = pageSize * bank.readUInt32BE(28);
  assert.ok(pageSize >= 512 && !(pageSize & (pageSize - 1)) && size > 0 && size <= bankSize);
  const file = join(folder, 'slot-' + slot + '.sqlite');
  writeFileSync(file, bank.subarray(0, size));
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    const rows = db.prepare('SELECT position, operator, lhs, rhs, result FROM history ORDER BY position').all();
    const actual = rows.map(r => [r.position, r.operator, r.lhs, r.rhs, r.result]);
    assert.deepEqual(actual, expected.map(([op, a, b, result], index) =>
      [index, op.charCodeAt(0), a * 1e6, b * 1e6, result * 1e6]));
  } finally { db.close(); }
  return size;
}

async function verify(core, rust, go, legacy) {
  const layout = await buildImage(core);
  const path = join(folder, core + '.bin');
  const binary = name => readFileSync(join(layout.build, name));
  const hashes = ['tasc.bin', 'tasc.elf', 'qemu_flash.bin'].map(name => [name, sha(binary(name))]);
  const phases = {};
  const product = ['*', 6, 7, 42], sum = ['+', 12, 3, 15], difference = ['-', 9, 12, -3];
  await runDevice(layout, path, async device => {
    const snapshot = async command => {
      const frame = await device.snapshot(command);
      assert.ok(!frame.event?.error, command + ' failed');
      return frame;
    };
    const manage = (action, bytes) => device.manage(action, bytes, parsePackage(bytes).digest);
    const grant = async () => assert.equal((await snapshot('event-write')).event.access, 'write');
    async function measure(label, resume = true) {
      const { output } = await snapshot('status');
      const report = output.join('\n');
      const free = report.match(/Heap free: (\d+) bytes/);
      const stats = report.match(/SQLITE opens=(\d+) writes=(\d+) used=(\d+) peak=(\d+) image=(\d+) floor=(\d+) stack=(\d+)/);
      assert.ok(free && stats, 'Missing status telemetry at ' + label);
      const [opens, writes, used, peak, image, floor, stack] = stats.slice(1).map(Number);
      assert.equal(used, 0, 'SQLite allocations retained at ' + label);
      assert.ok(peak <= 65536 && image <= 8192 && floor > 0 && stack > 0, label);
      phases[label] = { free: Number(free[1]), opens, writes, used, peak, image, floor, stack };
      console.log('MEMORY', core, label, JSON.stringify(phases[label]));
      if (resume) assert.equal((await snapshot('timer')).event.id, id);
    }
    async function compute([op, a, b, result]) {
      let frame;
      for (const key of a + op + b + '=') frame = await snapshot('key-' + key.charCodeAt(0));
      assert.equal(frame.event.ui.value, String(result));
    }
    async function older([op, a, b, result]) {
      const { event } = await snapshot('older');
      assert.equal(event.ui.value, String(result));
      assert.equal(event.ui.caption, [a, op, b].join(' '));
    }

    // Same sequence and sample points as the pre-SQLite firmware.
    await snapshot('home');
    await measure('boot', false);
    await manage('install', rust.bytes);
    await measure('rustInstall');
    await grant();
    await compute(product);
    await measure('rustSaved');
    const bytes = inspectHistory(path, 2, [product]);
    assert.equal(phases.rustSaved.image, bytes);
    await manage('update', go.bytes);
    await measure('goUpdate');
    assert.equal(phases.goUpdate.writes, phases.rustSaved.writes);
    await older(product);
    await snapshot('newer');
    await grant();
    await compute(sum);
    await measure('goSaved');
    assert.ok(phases.goSaved.peak > 0 && phases.goSaved.writes > phases.rustSaved.writes);
    inspectHistory(path, 2, [sum, product]);
    await snapshot('reboot');
    await measure('reboot', false);
    assert.equal((await device.manage('launch', id)).event.access, 'write');
    await measure('goLaunch');
    await older(sum);
    await older(product);
    await device.manage('remove', id);
    await measure('remove', false);
    erased(path, 2);

    // A v2 binary stores only its 512-byte private window. Upgrade its saved
    // calculation, then prove the migrated rows are in a real SQLite file.
    await manage('install', legacy.bytes);
    await grant();
    await compute(product);
    erased(path, 2);
    await snapshot('reboot');
    await manage('update', rust.bytes);
    await older(product);
    await snapshot('newer');
    await grant();
    await compute(sum);
    inspectHistory(path, 2, [sum, product]);

    // A valid package digest cannot rescue a malformed SQL1 descriptor.
    const bad = Buffer.from(rust.wasm);
    const offset = bad.indexOf('SQL1');
    assert.ok(offset >= 0 && offset === bad.lastIndexOf('SQL1'));
    bad[offset + 4] = 0;
    const invalid = createPackage({ ...rust.manifest, revision: 5 }, bad);
    const saved = slotBytes(path, 2);
    await assert.rejects(manage('update', invalid), /incompatible|schema|sqlite|database/i);
    assert.ok(slotBytes(path, 2).equals(saved));

    const renamed = Buffer.from(rust.wasm);
    renamed.write('g', offset + 8); // Valid identifier, incompatible table.
    const incompatible = createPackage({ ...rust.manifest, revision: 5 }, renamed);
    await assert.rejects(manage('update', incompatible), /incompatible|schema|sqlite|database/i);
    assert.ok(slotBytes(path, 2).equals(saved));

    const clone = name => createPackage({ ...rust.manifest, id: name }, rust.wasm);
    await manage('install', clone('other'));
    assert.equal((await snapshot('older')).event.ui.caption, 'No history');
    await snapshot('key-67'); // C
    await grant();
    await compute(difference);
    inspectHistory(path, 3, [difference]);
    assert.ok(slotBytes(path, 2).equals(saved));
    await snapshot('reboot');
    await device.manage('launch', id);
    await older(sum);
    await older(product);
    await device.manage('launch', 'other');
    await older(difference);
    await device.manage('remove', id);
    erased(path, 2);
    inspectHistory(path, 3, [difference]);
    await manage('install', clone('replacement'));
    assert.equal((await snapshot('older')).event.ui.caption, 'No history');
    await snapshot('key-67');
    await grant();
    await compute(product);
    inspectHistory(path, 2, [product]);
    inspectHistory(path, 3, [difference]);
    const recent = [product];
    for (let n = 1; n <= 11; n++) {
      await snapshot('key-67');
      recent.unshift(['+', n, 2, n + 2]);
      await compute(recent[0]);
    }
    await snapshot('reboot');
    await device.manage('launch', 'replacement');
    inspectHistory(path, 2, recent.slice(0, 10));
    for (const row of recent.slice(0, 10)) await older(row);
    await device.manage('remove', 'replacement');
    await device.manage('remove', 'other');
    erased(path, 2);
    erased(path, 3);
  });
  assert.ok(readFileSync(path).subarray(0x10000, 0x110000).equals(layout.image.subarray(0x10000, 0x110000)));
  for (const [name, digest] of hashes) assert.equal(sha(binary(name)), digest);
  console.log('PASS', core, 'SQLite history, migration, schema rejection, isolation, restart, removal, slot reuse, unchanged firmware', hashes[0][1]);
}

try {
  const rust = release('calculator.tasc', 3);
  const go = release('calculator-go.tasc', 4);
  const legacy = release('legacy/calculator-go.tasc', 2);
  for (const core of cores) await verify(core, rust, go, legacy);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
