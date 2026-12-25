// SPDX-License-Identifier: MPL-2.0
// Test the two firmware builds against the browser driver, using only
// synthetic samples, in-memory browser storage and disposable QEMU flash.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runDevice } from './console.mjs';
import { buildImage, cores } from './flash.mjs';
import { startCore } from '../../simulator/wasm/driver.ts';
import { createUI } from '../../simulator/wasm/ui.ts';
import { openClock } from '../../simulator/core/clock.ts';
import { openCalendar } from '../../simulator/core/calendar.ts';

assert.equal(process.env.TASC_FROZEN, '1');
const binary = name => Uint8Array.from(readFileSync('/simulator/wasm/' + name + '.wasm')).buffer;
const render = await createUI(binary('ui'));
const directory = mkdtempSync(join(tmpdir(), 'tasc-calendar-'));
const minute = stamp => Date.parse(stamp.replace(' ', 'T') + ':00Z') / 60000;

async function test(primary) {
  const path = join(directory, primary + '.bin');
  const bytes = new Map();
  const storage = { getItem: key => bytes.get(key) ?? null, setItem: (key, value) => bytes.set(key, value) };
  let frames = 0;
  let utc = minute('2028-02-29 08:00');
  let fix = null;
  const engine = await startCore(primary, storage, binary(primary));
  const clock = openClock(engine, storage, () => fix, () => utc);
  const app = openCalendar(engine, storage, clock);
  function compare(frame, pixels, label) {
    const actual = Buffer.from(frame.pixels, 'hex');
    assert.equal(actual.length, 9600);
    assert.ok(actual.equals(pixels), primary + ' differs from simulator on ' + label +
      ' at byte ' + actual.findIndex((b, i) => b !== pixels[i]));
    frames++;
  }
  await runDevice(await buildImage(primary), path, async d => {
    const send = (command, text) => d.snapshot(command, text);
    function sync(stamp) {
      utc = minute(stamp);
      d.send('sync ' + stamp);
    }
    function checkCalendar(frame, command) {
      const v = app.view(clock.now());
      assert.equal(frame.runtime.page, 'Calendar');
      assert.equal(frame.calendar.slot, v.slot);
      assert.equal(frame.calendar.mode, v.mode);
      compare(frame, render.calendar(v.now, v.stamp, v.title, v.hint, v.mode, v.lead, 15), command);
    }
    async function cal(key, text) {
      if (key === 'calendar') app.enter(clock.now());
      else app.action(key, clock.now(), true, text);
      const frame = await send(key, text);
      checkCalendar(frame, key);
      return frame.calendar;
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
    await cal('calendar');
    await cal('cal-new');
    assert.equal((await cal('cal-ok')).error, true);
    await cal('cal-type', 'Review');
    await cal('cal-ok');
    await cal('cal-type', '20270229');
    assert.equal((await cal('cal-ok')).error, true);
    await cal('cal-bk');
    await cal('cal-type', '8');
    await cal('cal-ok');
    await cal('cal-type', '2460');
    assert.equal((await cal('cal-ok')).error, true);
    await cal('cal-cancel');
    await cal('cal-new');
    await cal('cal-type', 'Review');
    await cal('cal-ok');
    await cal('cal-type', '2028-02-29');
    await cal('cal-ok');
    await cal('cal-type', '09:30');
    await cal('cal-ok');
    await cal('cal-inc');
    assert.equal((await cal('cal-ok')).count, 1);
    await cal('cal-edit');
    await cal('cal-type', 'Review 2');
    // Losing the fix during a title-only edit must not move the UTC appointment.
    await send('gps-off');
    fix = null;
    for (let i = 0; i < 4; i++) await cal('cal-ok');
    assert.equal(app.view(clock.now()).stamp, '2028-02-29 08:30');
    await send('gps-rome');
    fix = { latitude: 41.9028, longitude: 12.4964 };
    await cal('cal-del');
    await cal('cal-cancel');
    const prior = await send('home');
    assert.equal(prior.calendar.due, 0);
    sync('2028-02-29 08:19');
    assert.equal((await send('frame')).calendar.due, 0);
    await send('notes');
    const edit = { text: 'Unsaved', start: 7, end: 7, size: 15 };
    const draft = await send('preview', edit);
    sync('2028-02-29 08:20');
    const pending = await send('frame');
    const bitmap = Buffer.from(draft.pixels, 'hex');
    const buffer = render({ text: 'Unsaved', saved: '', start: 7, end: 7, size: 15, writable: true });
    assert.ok(bitmap.equals(buffer));
    compare(pending, render.pending(15), 'Notes draft under a pending alarm');
    const alarm = await send('home');
    assert.equal(alarm.calendar.due, 1);
    assert.notEqual(alarm.pixels, prior.pixels);
    render.launcher(alarm.runtime.selection, 15, 'Timer');
    compare(alarm, render.reminder('Review 2', '2028-02-29 09:30', 15), 'Home reminder');
    await send('reboot');
    sync('2028-02-29 08:45');
    fix = null;
    assert.equal((await send('home')).calendar.due, 1);
    assert.equal((await send('gps-tokyo')).calendar.offset, 540);
    fix = { latitude: 35.6762, longitude: 139.6503 };
    await cal('calendar');
    assert.equal(app.view(clock.now()).stamp, '2028-02-29 17:30');
    assert.equal((await cal('cal-ack')).due, 0);
    await cal('cal-edit');
    for (let i = 0; i < 3; i++) await cal('cal-ok');
    await cal('cal-inc');
    assert.equal(app.view(clock.now()).lead, 60);
    await cal('cal-cancel');
    await send('reboot');
    sync('2028-02-29 08:50');
    fix = null;
    assert.equal((await cal('calendar')).due, 0);
  });

  const other = cores.find(name => name !== primary);
  await runDevice(await buildImage(other), path, async d => {
    d.send('sync 2028-02-29 09:00');
    const frame = await d.snapshot('calendar');
    assert.equal(frame.calendar.count, 1);
    assert.equal(frame.calendar.due, 0);
    compare(frame, render.calendar('2028-02-29 09:00', '2028-02-29 08:30', 'Review 2', '1 saved', 0, 266, 15), 'cross boot');
    await d.snapshot('cal-del');
    assert.equal((await d.snapshot('cal-ok')).calendar.count, 0);
    await d.snapshot('reboot');
    assert.equal((await d.snapshot('calendar')).calendar.count, 0);
  });
  console.log('PASS', primary, 'Calendar →', other, frames, 'identical frames, UTC, manual and GPS clock, DST, reminders, edits, restart, acknowledgement and removal');
}

try {
  for (const core of cores) await test(core);
} finally { rmSync(directory, { recursive: true, force: true }); }
