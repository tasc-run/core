// SPDX-License-Identifier: MPL-2.0
// Two different flash images, never a Core swap on one virtual device.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { cartridge } from './cartridge.mjs';
import { inspect, runDevice } from './console.mjs';
import { buildImage, cores } from './flash.mjs';
import { startCore } from '../../simulator/wasm/driver.ts';
import { openClock } from '../../simulator/core/clock.ts';
import { organizer } from '../../simulator/core/organizer.ts';
import { mount, mediaKey } from '../../simulator/core/cartridge.ts';
import { decodeMedium, encodeMedium } from '../../simulator/media.ts';

assert.equal(process.env.TASC_FROZEN, '1');
const root = mkdtempSync(join(tmpdir(), 'tasc-portable-'));
const full = { apps: true, note: true, organizer: true, readOnly: false };
const binary = name => Uint8Array.from(readFileSync('/simulator/wasm/' + name + '.wasm')).buffer;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const app = readFileSync('/examples/calendar/dist/calendar.tasc');
const instant = '2028-02-29 08:00';

async function input(d, ...commands) {
  let frame;
  for (const command of commands) {
    frame = Array.isArray(command) ? await d.snapshot('cal-type', command[0]) : await d.snapshot(command);
  }
  return frame;
}
async function open(d, command) {
  assert.equal((await d.snapshot(command)).calendar.slot, 4, 'fresh category grant for ' + command);
  const granted = await d.snapshot('open');
  assert.equal(granted.runtime.page, 'Calendar');
  return granted;
}
async function inBrowser(bytes, kind, expected) {
  const values = new Map([[mediaKey, JSON.stringify(await decodeMedium(bytes))]]);
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  const card = mount(storage, values.get(mediaKey), full);
  const core = await startCore(kind, card.notes(storage), binary(kind));
  assert.equal(core.state.note, expected);
  const clock = openClock(core, storage, () => null, () => Date.parse('2028-02-29T08:00:00Z') / 60000);
  const guest = await organizer(core, storage, clock, () => true, { service: binary('organizer'), apps: [] }, card);
  guest.tick(clock.now(), 0);
  guest.enter('calendar');
  assert.equal(guest.page, 4);
  guest.action('open');
  assert.match(guest.view().labels.join(' '), /Caffè/);
  guest.enter('tasks');
  guest.action('open');
  assert.match(guest.view().labels.join(' '), /Rientro/);
  guest.action('org-right');
  core.save('Dal browser · ' + kind);
  const updated = await encodeMedium(card.medium);
  card.eject();
  assert.throws(() => card.records, /unavailable/);
  return updated;
}

async function roundtrip(primary) {
  const secondary = cores.find(name => name !== primary);
  const a = join(root, primary + '-a.bin'), b = join(root, primary + '-b.bin');
  const media = join(root, primary + '.tascart');
  const one = await buildImage(primary), two = await buildImage(secondary);
  const hashes = () => [one, two].flatMap(layout =>
    ['tasc.bin', 'tasc.elf', 'qemu_flash.bin'].map(name => sha(readFileSync(join(layout.build, name)))));
  const frozen = hashes();
  const card = await cartridge(media);
  const initial = await decodeMedium(await card.export());
  const dbPath = media + '.sqlite';
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE sample(id INTEGER PRIMARY KEY, title TEXT); INSERT INTO sample VALUES (1,'Sentiero')");
  db.close();
  const dbBytes = readFileSync(dbPath);
  initial.files.push({ kind: 'database', name: 'route.sqlite', data: dbBytes.toString('base64') });
  initial.generation++;
  await card.import(await encodeMedium(initial));

  await runDevice(one, a, async d => {
    d.send('sync ' + instant);
    await d.snapshot('save', 'Local A');
    const slots = (await d.snapshot('home')).apps;
    const before = sha(readFileSync(a));
    await d.pm('cart begin 7');
    await assert.rejects(d.pm('cart mount'), /Incomplete/);
    await card.mount(d, full);
    assert.deepEqual((await d.snapshot('notes')).apps, slots);
    await d.snapshot('save', 'Tè sulla scheda');
    await open(d, 'calendar');
    const written = await input(d, 'org-left', ['Caffè A'], 'open', ['20280301'], 'open', ['0900'], 'open', 'open', 'open');
    assert.equal(written.calendar.count, 1);
    await open(d, 'alarms');
    const status = await d.snapshot('status');
    console.log('PORTABLE', primary, status.output.find(line => line.startsWith('Heap free:')));
    assert.deepEqual(status.apps, slots);
    await assert.rejects(card.export(), /Eject/);
    await card.eject(d);
    const local = await d.snapshot('notes');
    assert.equal(local.note, 'Local A');
    assert.equal(local.calendar.count, 0);
    assert.deepEqual(local.apps, slots);
    assert.equal(sha(readFileSync(a)), before, 'mount must not modify internal flash');
    assert.equal((await d.snapshot('calendar')).calendar.slot, 5);
  });
  const aBytes = await card.export();
  assert.equal((await decodeMedium(aBytes)).note, 'Tè sulla scheda');

  // Load the bytes afresh on a different board. There is no shared memory.
  const second = await cartridge(media);
  await runDevice(two, b, async d => {
    d.send('sync ' + instant);
    await d.snapshot('save', 'Local B');
    const before = sha(readFileSync(b));
    await second.mount(d, full);
    const note = await d.snapshot('notes');
    assert.equal(note.note, 'Tè sulla scheda');
    assert.equal(note.calendar.count, 1);
    assert.ok(second.readFile(0).equals(dbBytes));
    await open(d, 'calendar');
    await open(d, 'tasks');
    const task = await input(d, 'org-left', ['Rientro B'], 'open', 'org-left');
    assert.equal(task.calendar.count, 2);
    await d.snapshot('save', 'Da B · ' + secondary);
    await second.eject(d);
    await assert.rejects(second.import(aBytes), /Stale/);
    assert.equal(sha(readFileSync(b)), before);
    assert.equal((await d.snapshot('notes')).note, 'Local B');
    await d.manage('install', app, inspect(app).digest);
    await d.snapshot('home');
    const installed = (await d.snapshot('frame')).apps;
    assert.ok(installed.some(p => p.id === 'calendar'));
    const snapshot = await second.export();
    await second.mount(d, { ...full, apps: false, readOnly: true });
    assert.equal((await open(d, 'calendar')).calendar.count, 2);
    const rejected = await input(d, 'org-left', ['Blocked'], 'open', ['20280302'], 'open', ['0900'], 'open', 'open', 'open');
    assert.equal(rejected.calendar.count, 2);
    await assert.rejects(d.snapshot('save', 'Should fail'), /read.only|did not confirm/i);
    await second.eject(d);
    assert.deepEqual(await second.export(), snapshot);
    await d.snapshot('reboot');
    d.send('sync ' + instant);
    assert.equal((await d.snapshot('notes')).note, 'Local B');
    assert.ok((await d.snapshot('calendar')).apps.some(p => p.id === 'calendar'));
  });

  const returning = await cartridge(media);
  assert.equal((await decodeMedium(await returning.export())).note, 'Da B · ' + secondary);
  await runDevice(one, a, async d => {
    d.send('sync ' + instant);
    const before = sha(readFileSync(a));
    await returning.mount(d, full);
    assert.equal((await d.snapshot('notes')).note, 'Da B · ' + secondary);
    assert.equal((await open(d, 'tasks')).calendar.count, 2);
    await returning.eject(d);
    assert.equal(sha(readFileSync(a)), before);
    const browser = await inBrowser(await returning.export(), secondary, 'Da B · ' + secondary);
    await returning.import(browser);
    await returning.mount(d, full);
    assert.equal((await d.snapshot('notes')).note, 'Dal browser · ' + secondary);
    assert.equal((await open(d, 'tasks')).calendar.count, 2);
    assert.ok(returning.readFile(0).equals(dbBytes));
    await returning.eject(d);
    assert.equal(sha(readFileSync(a)), before);
  });
  const result = await decodeMedium(await returning.export());
  const records = Buffer.from(result.organizer, 'base64');
  assert.ok(records.includes(Buffer.from('Caffè A')) && records.includes(Buffer.from('Rientro B')));
  assert.ok(records[96 + 6] & 1 || records[96 + 6] & 2, 'task change from browser persisted');
  const copy = dbPath + '.returned';
  writeFileSync(copy, Buffer.from(result.files[0].data, 'base64'));
  const check = new DatabaseSync(copy, { readOnly: true });
  assert.equal(check.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.equal(check.prepare('SELECT title FROM sample').get().title, 'Sentiero');
  check.close();
  assert.deepEqual(hashes(), frozen);
  console.log('PASS', primary, 'A →', secondary, 'B → A, browser exchange, grants, files, local install and byte-identical flash');
}
try { for (const core of cores) await roundtrip(core); }
finally { rmSync(root, { recursive: true, force: true }); }
