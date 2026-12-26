// SPDX-License-Identifier: MPL-2.0
// Exercise the reviewed .tasc files through App Manager, with synthetic records
// on disposable flash. No network, real coordinates or owner data are required.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect, runDevice } from './console.mjs';
import { buildImage, cores } from './flash.mjs';
import { createPackage, parsePackage } from '/project/apps/package.ts';
import { startCore } from '../../simulator/wasm/driver.ts';
import { createUI } from '../../simulator/wasm/ui.ts';
import { openClock } from '../../simulator/core/clock.ts';
import { organizer } from '../../simulator/core/organizer.ts';

assert.equal(process.env.TASC_FROZEN, '1');
const binary = name => Uint8Array.from(readFileSync('/simulator/wasm/' + name + '.wasm')).buffer;
const render = await createUI(binary('ui'));
const directory = mkdtempSync(join(tmpdir(), 'tasc-organizer-'));
const minute = stamp => Date.parse(stamp.replace(' ', 'T') + ':00Z') / 60000;
const ids = ['calendar', 'clock', 'tasks'];
const apps = ids.map(id => readFileSync('/examples/' + id + '/dist/' + id + '.tasc'));
const sources = { service: binary('organizer'), apps: apps.map(b => Uint8Array.from(b).buffer) };

async function test(primary) {
  const path = join(directory, primary + '.bin');
  const bytes = new Map();
  const storage = { getItem: key => bytes.get(key) ?? null, setItem: (key, value) => bytes.set(key, value) };
  let frames = 0;
  let utc = minute('2028-02-29 08:00');
  let fix = null;
  let engine, clock, app;
  async function start(kind) {
    engine = await startCore(kind, storage, binary(kind));
    clock = openClock(engine, storage, () => fix, () => utc);
    app = await organizer(engine, storage, clock, () => true, sources);
  }
  await start(primary);
  function compare(frame, pixels, label) {
    const actual = Buffer.from(frame.pixels, 'hex');
    assert.equal(actual.length, 9600);
    assert.ok(actual.equals(pixels), primary + ' differs from simulator on ' + label +
      ' at byte ' + actual.findIndex((b, i) => b !== pixels[i]) + ' (frame ' + frames + ')');
    frames++;
  }
  function check(frame, key) {
    const v = app.view();
    assert.equal(frame.runtime.page, 'Calendar');
    assert.equal(frame.calendar.slot, app.page, key + ' page, frame ' + frames);
    assert.equal(frame.calendar.mode, app.mode, key + ' mode');
    assert.equal(frame.calendar.count, app.count, key + ' record count');
    assert.equal(frame.calendar.due, app.due, key + ' due');
    const sheet = render.sheet(v.lines, 15);
    if (app.due && app.page !== 3) render.pending(15);
    compare(frame, sheet, key);
    return v.labels;
  }
  await runDevice(await buildImage(primary), path, async d => {
    const send = (command, text) => d.snapshot(command, text);
    function sync(stamp) {
      utc = minute(stamp);
      d.send('sync ' + stamp);
      app.tick(clock.now(), 0);
    }
    const direct = ['calendar','alarms','tasks','notifications','preferences','organizer'];
    async function keys(...sequence) {
      let last;
      for (const key of sequence) {
        const [command, text] = typeof key === 'string' ? [key] : ['cal-type', key[0]];
        app.tick(clock.now(), 0);
        if (direct.includes(command)) app.enter(command);
        else app.action(command, text);
        last = check(await send(command, text), command);
      }
      return last;
    }
    async function install(i) {
      const file = apps[i];
      const frame = await d.manage('install', file, inspect(file).digest);
      assert.equal(frame.event.id, ids[i]);
      app.tick(clock.now(), 0);
      app.enter(direct[i]);
      check(frame, 'install ' + ids[i]);
    }
    async function time(key, text) {
      if (key === 'clock') clock.enter();
      else clock.action(key, true, text);
      const frame = await send(key, text);
      const v = clock.view();
      if (frame.runtime.page === 'Clock')
        compare(frame, render.clock(v.stamp, v.zone, v.hint, v.mode, v.automatic, 15), key);
      return frame;
    }

    assert.equal((await send('home')).calendar.now, 0);
    sync('2028-02-29 08:00');
    await send('settings');
    assert.equal((await send('up')).runtime.selection, 6); // Find my device
    assert.equal((await send('up')).runtime.selection, 5);
    assert.equal((await send('up')).runtime.selection, 4);
    assert.equal((await send('open')).runtime.page, 'Clock');
    await time('clock');
    await time('clk-source');
    await time('clk-plus');
    await time('clk-date');
    await time('clk-type', '20270229');
    assert.equal((await time('clk-save')).calendar.error, true);
    await time('clk-date');
    await time('clk-type', '20280229');
    await time('clk-time');
    await time('clk-type', '0915');
    const saved = await time('clk-save');
    assert.equal(saved.runtime.page, 'Settings');
    assert.equal(saved.calendar.now, minute('2028-02-29 09:00'));
    assert.equal(saved.calendar.offset, 15);
    await send('reboot');
    sync('2028-02-29 08:01');
    const restored = await time('clock');
    assert.equal(restored.calendar.now, minute('2028-02-29 09:01'));
    assert.equal(restored.calendar.manual, true);
    await time('clk-minus');
    await time('clk-source');
    await time('clk-save');
    fix = { latitude: 41.9028, longitude: 12.4964 };
    assert.equal((await send('gps-rome')).calendar.offset, 60);
    d.send('fixutc 2028-02-29 08:05');
    assert.equal((await send('home')).calendar.now, minute('2028-02-29 08:05'));
    await send('power');
    assert.equal((await send('sensors-toggle')).calendar.gps, false);
    assert.equal((await send('sensors-toggle')).calendar.gps, true);
    assert.equal((await send('gps-off')).calendar.now, utc);
    await send('gps-rome');
    await time('clock');
    await send('back');
    sync('2028-03-26 00:59');
    assert.equal((await send('home')).calendar.offset, 60);
    sync('2028-03-26 01:00');
    assert.equal((await send('home')).calendar.offset, 120);
    sync('2028-02-29 08:00');
    await install(0);
    assert.equal(app.page, 4);
    await keys('open', 'org-left', ['Caffè e tè'], 'open', ['20280229'], 'open', ['0930'], 'open',
      'org-right', 'open', 'org-right', 'open');
    assert.equal(app.count, 1);
    assert.match((await keys('org-right')).join(' '), /29\*/);
    assert.match((await keys('org-right')).join(' '), /Caffè/);
    await keys('org-right');
    const prior = await send('home');
    assert.equal(prior.calendar.due, 0);
    sync('2028-02-29 08:19');
    assert.equal((await send('frame')).calendar.due, 0);
    await send('notes');
    const draft = await send('preview', {text:'Unsaved',start:7,end:7,size:15});
    sync('2028-02-29 08:20');
    const pending = await send('frame');
    const buffer = render({ text: 'Unsaved', saved: '', start: 7, end: 7, size: 15, writable: true });
    assert.ok(Buffer.from(draft.pixels, 'hex').equals(buffer));
    compare(pending, render.pending(15), 'Notes draft under a pending alarm');
    const alarm = await send('home');
    assert.equal(alarm.calendar.due, 1);
    render.launcher(alarm.runtime.selection, 15, alarm.launcher);
    compare(alarm, render.reminder('Caffè e tè', '2028-02-29 09:30', 15), 'Home reminder');
    await keys('notifications', 'open', 'org-right');
    assert.equal(app.due, 0);
    assert.match((await keys('calendar')).join(' '), /03\/01\/2028/);
    await install(2);
    const task = await keys('open', 'org-left', ['Comprare il tè'], 'open', 'org-left', 'org-right');
    assert.match(task.join(' '), /\[x\]Comprare/);
    assert.doesNotMatch(task.join(' '), /Caffè/);
    await install(1);
    await keys('open', 'org-left', ['Sveglia'], 'open', 'open', 'open', 'open', 'open');
    assert.equal(app.count, 3);
    await keys('org-right');
    await send('open');
    await new Promise(resolve => setTimeout(resolve, 1250));
    const elapsed = await send('open');
    assert.notEqual(elapsed.pixels, (await send('org-left')).pixels);
    await keys('org-right', ['2'], 'open');
    assert.equal(app.count, 4);
    const world = await keys('org-right', 'org-right', 'org-right');
    assert.match(world.join(' '), /Sydney/);
    // Quiet suppresses banners, but does not drop an overdue deadline.
    await keys('preferences','down','down','down','down','open');
    sync('2028-02-29 08:22');
    assert.equal((await send('home')).calendar.due, 0);
    await keys('preferences','down','down','down','down','open');
    assert.ok(app.due);
    await keys('notifications','open');
    await keys('preferences','down','down','down','down','down','open');
    await send('home');
    assert.equal((await send('sleep')).runtime.page, 'Sleep');
    sync('2028-02-29 08:25');
    const awake = await send('frame');
    assert.equal(awake.runtime.page, 'Home');
    assert.ok(awake.calendar.due);
    await keys('notifications','open');
    // Revoke calendar write, keep read access and try to edit a stored item.
    await keys('preferences','up','open','down','open');
    await keys('calendar','open','org-left',['Rejected'],'open','open','open','open','open');
    assert.match(app.view().labels.join(' '), /denied/);
    await keys('preferences','up','open','down','open');
    const prefs = await keys('preferences','open','down','open','down','open','down','open');
    assert.match(prefs.join(' '), /Lingua/);
    const localized = await keys('calendar');
    assert.match(localized.join(' '), /Calendario/);
    assert.match(localized.join(' '), /01\/03\/2028/);
    const status = (await send('status')).output.join('\n');
    const free = status.match(/Heap free: (\d+)/)?.[1];
    const perf = status.match(/peak=(\d+).*floor=(\d+) stack=(\d+)/);
    assert.ok(+free > 0 && +perf?.[1] > 0 && +perf[3] > 0);
    console.log('MEMORY', primary, 'heap', free, 'sqlite peak', perf[1], 'floor', perf[2], 'stack remaining', perf[3]);
    const pkg = parsePackage(apps[0]);
    const update = createPackage({...pkg.manifest, revision: 2}, pkg.wasm);
    const changed = await d.manage('update', update, inspect(update).digest);
    assert.equal(changed.calendar.slot, 4, 'fresh approval on upgrade');
    assert.equal((await send('open')).calendar.count, 4);
    await d.manage('remove','calendar');
    assert.equal((await send('calendar')).calendar.slot, 5);
    await d.manage('install',apps[0],inspect(apps[0]).digest);
    await send('open');
    assert.equal((await send('reboot')).calendar.count, 4);
  });
  const alternate = cores.find(name => name !== primary);
  fix = null;
  await start(alternate);
  await runDevice(await buildImage(alternate), path, async d => {
    d.send('sync 2028-02-29 08:25');
    for (const name of ['calendar','tasks','alarms']) {
      app.tick(clock.now(), 0);
      app.enter(name);
      const frame = await d.snapshot(name);
      assert.equal(frame.calendar.count, 4);
      assert.equal(frame.calendar.due, 0);
      check(frame, 'cross boot ' + name);
    }
  });
  const flash = readFileSync(path);
  const filename = path + '.sqlite';
  let verified = false;
  for (let bank = 0x3e0000; bank < 0x400000; bank += 16384) {
    if (flash.toString('latin1', bank, bank+15) !== 'SQLite format 3') continue;
    const n = flash.readUInt32BE(bank + 28) * flash.readUInt16BE(bank+16);
    assert.ok(n > 0 && n <= 16384);
    writeFileSync(filename, flash.subarray(bank, bank+n));
    const db = new DatabaseSync(filename, {readOnly:true});
    try {
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      const rows = db.prepare('SELECT kind,flags,title FROM organizer ORDER BY slot').all();
      if (rows.length === 4 && rows[2].flags === 1 && rows[3].flags === 1) {
        assert.deepEqual(rows.map(row => row.kind), [1,3,2,4]);
        assert.equal(rows[0].title, 'Caffè e tè');
        assert.equal(rows[1].title, 'Comprare il tè');
        assert.equal(rows[1].flags, 2);
        verified = true;
      }
    } finally { db.close(); }
  }
  assert.ok(verified, 'Missing committed SQLite snapshot');
  console.log('PASS', primary, frames, 'identical frames, app lifecycle, Unicode, recurrence, reminders, wake, SQLite and cross-Core restart');
}
try {
  for (const primary of cores) await test(primary);
} finally { rmSync(directory, { recursive:true, force:true }); }
