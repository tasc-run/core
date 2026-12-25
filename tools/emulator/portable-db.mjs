// SPDX-License-Identifier: MPL-2.0
// Two independent ESP32-S3 flash images. Move only the encoded medium between them.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { cartridge } from './cartridge.mjs';
import { inspect, runDevice } from './console.mjs';
import { buildImage, cores } from './flash.mjs';
import { mount, mediaKey } from '../../simulator/core/cartridge.ts';
import { calculatorReleases, openWidgets } from '../../simulator/core/widgets.ts';
import { decodeMedium, encodeMedium } from '../../simulator/media.ts';

assert.equal(process.env.TASC_FROZEN, '1', 'Run with both firmware builds frozen');
const dir = mkdtempSync(join(tmpdir(), 'tasc-history-'));
const database = { apps: false, note: false, organizer: false, database: true, readOnly: false };
const fileHash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const app = suffix => readFileSync('/examples/calculator/dist/calculator' + suffix + '.tasc');
const product = [6, '*', 7, 42], sum = [12, '+', 3, 15], difference = [9, '-', 12, -3];
const localA = [7, '+', 1, 8], localB = [5, '*', 5, 25];

function checkImage(bytes, expected) {
  // Independent SQLite, never a peek at the screen or the guest's data window.
  const path = join(dir, 'history.sqlite');
  writeFileSync(path, bytes);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2);
    const rows = db.prepare('SELECT position,operator,lhs,rhs,result FROM history ORDER BY position').all();
    assert.deepEqual(rows.map(row => Object.values(row)), expected.map(([a, op, b, result], i) =>
      [i, op.charCodeAt(0), a * 1e6, b * 1e6, result * 1e6]));
    assert.equal(db.prepare('SELECT completed FROM stats WHERE position=0').get()?.completed ?? 0, expected.length);
  } finally { db.close(); }
}

function checkView(view, [a, op, b, result]) {
  assert.equal(view.caption, [a, op, b].join(' '));
  assert.equal(view.value, String(result));
}

async function compute(d, [a, op, b, result]) {
  let frame;
  for (const key of 'C' + a + op + b + '=') {
    frame = await d.snapshot('key-' + key.charCodeAt(0));
    assert.equal(frame.event.error, false, 'input ' + key);
  }
  assert.equal(frame.event.ui.value, String(result));
}
async function older(d, entries) {
  for (const entry of entries) checkView((await d.snapshot('older')).event.ui, entry);
}

async function browserUpdate(bytes) {
  const values = new Map([[mediaKey, JSON.stringify(await decodeMedium(bytes))]]);
  const store = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  const card = mount(store, store.getItem(mediaKey), database);
  const guest = await openWidgets(Uint8Array.from(app('')).buffer, calculatorReleases.rust.pin,
    () => 15, await card.calculatorDatabase());
  checkView(guest.history('older'), sum);
  checkView(guest.history('older'), product);
  for (const key of 'C9-12=') guest.press(key);
  assert.equal(guest.view().value, '-3');
  const next = await encodeMedium(card.medium);
  card.eject();
  assert.throws(() => guest.history('older'), /unavailable/);
  return next;
}

async function roundtrip(primary) {
  const secondary = cores.find(name => name !== primary);
  const layouts = [await buildImage(primary), await buildImage(secondary)];
  const hashes = () => layouts.flatMap(layout => ['tasc.bin', 'tasc.elf', 'qemu_flash.bin']
    .map(name => fileHash(join(layout.build, name))));
  const frozen = hashes();
  const a = join(dir, primary + '-a.bin'), b = join(dir, primary + '-b.bin');
  const mediumA = await cartridge(a + '.tascart'), mediumB = await cartridge(b + '.tascart');
  async function prepare(d, bytes, sample) {
    await d.manage('install', bytes, inspect(bytes).digest);
    assert.equal((await d.snapshot('event-write')).event.access, 'write');
    await compute(d, sample);
    await older(d, [sample]);
  }
  async function launch(d, card, options) {
    await card.mount(d, options);
    const frame = await d.manage('launch', 'calculator');
    assert.equal(frame.event.access, 'read', 'fresh permission on each mount');
    await assert.rejects(d.manage('remove', 'calculator'), /Eject/);
  }
  async function restore(d, card, sample, path, original) {
    await card.eject(d);
    assert.throws(() => card.database('calculator'));
    assert.equal(fileHash(path), original, 'portable session changed device flash');
    assert.equal((await d.manage('launch', 'calculator')).event.access, 'write');
    await older(d, [sample]);
  }
  await runDevice(layouts[0], a, async d => {
    await prepare(d, app(''), localA);
    const original = fileHash(a);
    await launch(d, mediumA, { ...database, apps: true, note: true, organizer: true });
    assert.equal((await d.snapshot('older')).event.ui.caption, 'No history');
    assert.equal((await d.snapshot('event-write')).event.access, 'write');
    await compute(d, product);
    checkImage(mediumA.database('calculator'), [product]);
    const status = (await d.snapshot('status')).output;
    for (const prefix of ['Heap free:', 'SQLITE ']) {
      const row = status.find(s => s.startsWith(prefix));
      assert.ok(row);
      console.log('CARTRIDGE SQL', primary, row);
    }
    await restore(d, mediumA, localA, a, original);
  });
  const first = await mediumA.export();
  await mediumB.import(first);
  await runDevice(layouts[1], b, async d => {
    await prepare(d, app('-go'), localB);
    const original = fileHash(b);
    await launch(d, mediumB, database);
    await older(d, [product]);
    await d.snapshot('newer');
    assert.equal((await d.snapshot('event-write')).event.access, 'write');
    await compute(d, sum);
    checkImage(mediumB.database('calculator'), [sum, product]);
    await restore(d, mediumB, localB, b, original);
  });
  const second = await mediumB.export();
  await mediumA.import(second);
  await assert.rejects(mediumA.import(first), /Stale/);
  // Cold boot the original device and check B's edit before the browser touches the file.
  await runDevice(layouts[0], a, async d => {
    const original = fileHash(a);
    await launch(d, mediumA, { ...database, readOnly: true });
    await older(d, [sum, product]);
    assert.equal((await d.snapshot('event-write')).event.access, 'read');
    assert.ok((await d.snapshot('erase-history')).event.error);
    await compute(d, difference);
    checkImage(mediumA.database('calculator'), [sum, product]);
    await restore(d, mediumA, localA, a, original);
    assert.deepEqual(await mediumA.export(), second);
    await mediumA.import(await browserUpdate(second));
    const baseline = fileHash(a);
    await launch(d, mediumA, database);
    await older(d, [difference, sum, product]);
    checkImage(mediumA.database('calculator'), [difference, sum, product]);
    await restore(d, mediumA, localA, a, baseline);
  });
  assert.deepEqual(hashes(), frozen);
  console.log('PASS SQLite cartridge', primary, 'A →', secondary, 'B → A, cold boot, read only, local histories, Wasm, flash and integrity');
}
try { for (const core of cores) await roundtrip(core); }
finally { rmSync(dir, { recursive: true, force: true }); }
