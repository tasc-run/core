// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layouts, powerRows, settingsRows } from './caret.ts';
import { calendarHit, clockHit, navigate, settingsHit } from './input.ts';

test('keyboard, buttons and trackball agree on navigation, preserve typing and wake without opening', () => {
  for (const page of ['Home', 'Power', 'Device', 'Finder', 'Settings', 'Timer', 'Calendar', 'Clock']) {
    assert.equal(navigate(page, { source: 'keyboard', key: 'Enter' }), 'open');
    assert.equal(navigate(page, { source: 'button', action: 'open' }), 'open');
    assert.equal(navigate(page, { source: 'trackball', x: -1, y: 1, pressed: true }), 'open');
    assert.equal(navigate(page, { source: 'trackball', x: -1, y: 2 }), 'down');
  }
  assert.equal(navigate('Power', { source: 'trackball', x: -3, y: 1 }), 'left');
  assert.equal(navigate('Home', { source: 'trackball', x: -3, y: 1 }), 'up');
  assert.equal(navigate('Home', { source: 'keyboard', key: 'ArrowRight' }), undefined);
  assert.equal(navigate('Notes', { source: 'keyboard', key: 'Enter' }), undefined);
  assert.equal(navigate('Notes', { source: 'button', action: 'back' }), 'back');
  assert.equal(navigate('Sleep', { source: 'button', action: 'open' }), 'wake');
  assert.equal(navigate('Sleep', { source: 'trackball', x: 0, y: 0 }), undefined);
});

test('native hit areas respect layout rows, margins and gaps at every size', () => {
  for (const { size, button } of layouts) {
    const { top, step, height } = settingsRows(size);
    const power = powerRows(size);
    const hit = (x: number, y: number) => settingsHit('Settings', size, x, y);
    assert.equal(hit(48, 16), undefined);
    assert.equal(hit(20, 16), 'back');
    assert.equal(hit(192, 16), 'home');
    assert.equal(hit(11, top), undefined);
    assert.equal(hit(119, top), 'text-prev');
    assert.equal(hit(120, top + step), 'theme-next');
    assert.equal(hit(120, top + height), undefined);
    assert.equal(hit(200, top + step * 2), 'device');
    assert.equal(hit(13, top + step * 3), 'power');
    assert.equal(hit(13, top + step * 4), 'clock');
    assert.equal(hit(13, top + step * 5), 'preferences');
    assert.equal(hit(13, top + step * 6), 'finder');
    assert.equal(hit(13, top + step * 7), undefined);
    const finder = (x: number, y: number) => settingsHit('Finder', size, x, y);
    assert.equal(finder(20, 16), 'back');
    assert.equal(finder(192, 16), 'home');
    assert.equal(finder(12, 216), 'find-mesh');
    assert.equal(finder(227, 255), 'find-mesh');
    assert.equal(finder(12, 256), undefined);
    assert.equal(finder(12, button - 1), undefined);
    assert.equal(finder(12, button), 'find-first');
    assert.equal(finder(115, 309), 'find-first');
    assert.equal(finder(116, button), undefined);
    assert.equal(finder(123, button), undefined);
    assert.equal(finder(124, button), 'find-second');
    assert.equal(finder(227, 309), 'find-second');
    assert.equal(finder(227, 310), undefined);
    assert.equal(hit(228, top + step * 3), undefined);
    assert.equal(settingsHit('Device', size, 90, button), 'left');
    assert.equal(settingsHit('Device', size, 170, button), 'right');
    assert.equal(settingsHit('Device', size, 170, 310), undefined);
    assert.equal(settingsHit('Power', size, 85, top), undefined);
    for (const [i, action] of ['saver-toggle', 'sensors-toggle', 'sleep'].entries())
      assert.equal(settingsHit('Power', size, 85, power.top + i * power.step), action);
    assert.equal(settingsHit('Sleep', size, -1, 145), undefined);
    assert.equal(settingsHit('Sleep', size, 239, 319), 'wake');
  }
});

test('Calendar changes its bottom controls by mode and Date & time exposes all rows', () => {
  assert.equal(calendarHit(120, 239, 0), undefined);
  assert.equal(calendarHit(120, 240, 0), 'cal-new');
  assert.equal(calendarHit(220, 315, 0), 'cal-ack');
  assert.equal(calendarHit(220, 316, 0), undefined);
  assert.equal(calendarHit(40, 260, 2), 'cal-bk');
  assert.equal(calendarHit(40, 260, 4), 'cal-dec');
  assert.equal(calendarHit(210, 260, 4), 'cal-inc');
  assert.equal(calendarHit(120, 280, 5), 'cal-ok');
  assert.equal(calendarHit(210, 280, 5), 'cal-cancel');
  assert.equal(clockHit(80, 60), 'clk-source');
  assert.equal(clockHit(119, 105), 'clk-minus');
  assert.equal(clockHit(120, 105), 'clk-plus');
  assert.equal(clockHit(70, 165), 'clk-date');
  assert.equal(clockHit(70, 190), 'clk-time');
  assert.equal(clockHit(70, 230), undefined);
  assert.equal(clockHit(79, 258), 'clk-cancel');
  assert.equal(clockHit(80, 258), 'clk-bk');
  assert.equal(clockHit(160, 310), 'clk-save');
  assert.equal(clockHit(160, 311), undefined);
});
