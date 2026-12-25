// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { startCore, type CoreKind } from '../wasm/driver.ts';
import { openCalendar } from './calendar.ts';
import { openClock } from './clock.ts';
import { defaults, samples } from '../lab.ts';

function storage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem(key: string, value: string) { values.set(key, value); },
  };
}

async function device(kind: CoreKind, data = storage()) {
  const binary = readFileSync(new URL('../wasm/' + kind + '.wasm', import.meta.url));
  const core = await startCore(kind, data, Uint8Array.from(binary).buffer);
  const lab = defaults();
  let minute = core.minute('2026-03-28 23:50');
  const clock = openClock(core, data, () => samples(lab).gnss?.fix ?? null, () => minute);
  const calendar = openCalendar(core, data, clock);
  calendar.enter(clock.now());
  const view = () => calendar.view(clock.now());
  const act = (key: string, text?: string, writable = true) => {
    calendar.action('cal-' + key, clock.now(), writable, text);
    return view();
  };
  function add(title: string, date: string, time: string) {
    act('new');
    for (const value of [title, date, time]) { act('type', value); act('ok'); }
  }
  return { core, calendar, clock, data, lab, view, act, add, advance(by: number) { minute += by; } };
}

for (const kind of ['rust', 'tinygo'] as const) {
  test(kind + ' Calendar checks Gregorian dates, crosses midnight, persists due and ack across Cores', async () => {
    const { core, data, act, view, add, advance } = await device(kind);
    assert.equal(core.minute('2026-02-29 12:00'), 0);
    assert.equal(core.stamp(core.minute('2028-02-29 12:00')), '2028-02-29 12:00');
    assert.equal(core.minute('2026-02-01 24:00'), 0);
    act('new');
    assert.equal(act('ok').hint, 'Title required');
    assert.equal(act('type', '123456789012345').hint, '14 ASCII max');
    act('type', 'Sample');
    act('ok');
    act('type', '20260229');
    assert.equal(act('ok').hint, 'Invalid date');
    act('cancel');
    assert.equal(data.values.size, 0);
    add('Breakfast', '20260329', '0900');
    act('dec');
    act('ok');
    add('Wake', '20260329', '0005');
    act('inc');
    assert.equal(act('ok', undefined, false).hint, 'Storage error');
    assert.equal(act('ok').hint, '2 saved');
    assert.equal(act('next').title, 'Breakfast');
    assert.equal(act('prev').title, 'Wake');
    act('edit');
    act('type', 'Discard');
    assert.equal(act('cancel').title, 'Wake');
    advance(4);
    assert.equal(view().reminder, undefined);
    advance(1);
    assert.equal(view().reminder?.title, 'Wake');
    const other = await device(kind === 'rust' ? 'tinygo' : 'rust', data);
    other.advance(40);
    assert.equal(other.view().canAck, true);
    assert.equal(other.act('ack').reminder, undefined);
    assert.equal(other.act('edit').title, 'Wake');
    other.act('type', 'Renamed');
    for (let i = 0; i < 4; i++) other.act('ok');
    const reboot = await device(kind, data);
    reboot.advance(24 * 60);
    assert.equal(reboot.view().reminder, undefined);
    assert.equal(reboot.view().title, 'Renamed');
    reboot.act('del');
    assert.equal(reboot.act('cancel').title, 'Renamed');
    reboot.act('del');
    assert.equal(reboot.act('ok').title, 'Breakfast');
    assert.equal(reboot.view().hint, '1 saved');
    assert.equal(act('ack').hint, 'Storage error');
    assert.equal((await device(kind, data)).view().title, 'Breakfast');
  });

  test(kind + ' synthetic GNSS resolves local time per appointment, skips gaps and preserves repeated hours', async () => {
    const { clock, lab, add, act, view } = await device(kind);
    assert.equal(clock.view().hint, 'No GPS - host UTC');
    lab.gnss = 'fix';
    assert.equal(clock.view().hint, 'GPS zone unknown');
    lab.gnss = 'rome';
    assert.equal(clock.view().stamp, '2026-03-29 00:50');
    assert.equal(clock.view().zone, 'UTC+01:00');
    assert.equal(clock.local('2026-03-29 01:00'), '2026-03-29 03:00');
    assert.equal(clock.utc('2026-03-29 02:15'), '');
    assert.equal(clock.utc('2026-10-25 02:15', '2026-10-25 00:15'), '2026-10-25 00:15');
    assert.equal(clock.utc('2026-10-25 02:15', '2026-10-25 01:15'), '2026-10-25 01:15');
    add('Gap', '20260329', '0215');
    assert.equal(act('ok').hint, 'Invalid time');
    act('cancel');
    add('Meet', '20260329', '0315');
    assert.equal(act('ok').stamp, '2026-03-29 03:15');
    lab.gnss = 'london';
    assert.equal(view().stamp, '2026-03-29 02:15');
    lab.gnss = 'tokyo';
    assert.equal(view().stamp, '2026-03-29 10:15');
    act('edit');
    act('type', 'Renamed');
    lab.sensors = false;
    for (let step = 0; step < 4; step++) act('ok');
    assert.equal(view().title, 'Renamed');
    assert.equal(view().stamp, '2026-03-29 01:15');
    assert.equal(clock.view().hint, 'No GPS - host UTC');
  });

  test(kind + ' GPS time and zone are independent and blocked sensors fall back to the host', async () => {
    const { core, lab, data } = await device(kind);
    const host = core.minute('2026-03-28 01:00');
    let fix = core.minute('2026-01-02 12:00');
    const clock = openClock(core, data, () => samples(lab, fix).gnss?.fix ?? null, () => host);
    lab.gnss = 'fix';
    assert.equal(clock.now(), '2026-01-02 12:00');
    assert.equal(clock.view().hint, 'GPS zone unknown');
    lab.gnss = 'rome';
    assert.equal(clock.view().stamp, '2026-01-02 13:00');
    clock.action('clk-plus', true);
    assert.equal(clock.view().hint, 'Fallback zone');
    assert.equal(clock.view().zone, 'UTC+00:15');
    assert.equal(clock.view().stamp, '2026-01-02 13:00');
    clock.action('clk-save', true);
    lab.sensors = false;
    assert.equal(clock.now(), '2026-03-28 01:00');
    assert.equal(clock.local(clock.now()), '2026-03-28 01:15');
    lab.sensors = true;
    fix = 0;
    assert.equal(clock.now(), '2026-03-28 01:00');
    fix = core.minute('2026-01-02 12:00');
    clock.action('clk-source', true);
    clock.action('clk-save', true);
    assert.equal(clock.now(), '2026-03-28 01:00');
  });

  test(kind + ' clock stores a manual delta, advances after boot and preserves the instant when only zone changes', async () => {
    const { clock, data, advance } = await device(kind);
    clock.action('clk-source', true);
    clock.action('clk-plus', true);
    clock.action('clk-date', true);
    clock.action('clk-type', true, '20280229');
    clock.action('clk-time', true);
    clock.action('clk-type', true, '2415');
    assert.equal(clock.action('clk-save', true), undefined);
    assert.equal(clock.view().hint, 'Invalid date/time');
    clock.action('clk-time', true);
    clock.action('clk-type', true, '0015');
    assert.equal(clock.action('clk-save', false), undefined);
    assert.equal(clock.now(), '2026-03-28 23:50');
    assert.equal(clock.action('clk-save', true), true);
    assert.equal(clock.now(), '2028-02-29 00:00');
    advance(10);
    assert.equal(clock.now(), '2028-02-29 00:10');
    const reboot = await device(kind, data);
    reboot.advance(20);
    assert.equal(reboot.clock.view().stamp, '2028-02-29 00:35');
    reboot.clock.action('clk-minus', true);
    assert.equal(reboot.clock.action('clk-save', true), true);
    assert.equal(reboot.clock.now(), '2028-02-29 00:20');
    assert.equal(reboot.clock.view().stamp, '2028-02-29 00:20');
  });

  test(kind + ' full or corrupt calendar storage cannot overwrite previous records', async () => {
    const { add, act, data } = await device(kind);
    for (let i = 0; i < 16; i++) {
      add('A' + i, '20260329', '10' + String(i).padStart(2, '0'));
      assert.equal(act('ok').hint, (i + 1) + ' saved');
    }
    const before = data.getItem('tasc.core.calendar.v1');
    add('Overflow', '20260329', '1100');
    assert.equal(act('ok').hint, 'Calendar full');
    assert.equal(data.getItem('tasc.core.calendar.v1'), before);
    data.setItem('tasc.core.calendar.v1', 'invalid');
    const broken = await device(kind, data);
    assert.equal(broken.act('new').hint, 'Storage error');
    assert.equal(data.getItem('tasc.core.calendar.v1'), 'invalid');
  });
}
