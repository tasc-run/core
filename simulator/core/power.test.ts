// SPDX-License-Identifier: MPL-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { powerSettings, power } from './power.ts';
import { startCore } from '../wasm/driver.ts';
import { defaults } from '../lab.ts';
import { capabilities } from '../profile.ts';

for (const kind of ['rust', 'tinygo'] as const) {
  test(kind + ' power policy distinguishes unknown, low, plugged in and manually blocked sensors', async () => {
    const binary = Uint8Array.from(readFileSync(new URL('../wasm/' + kind + '.wasm', import.meta.url))).buffer;
    const core = await startCore(kind, undefined, binary);
    let value: string | null = null;
    const store = { getItem: () => value, setItem: (_: string, next: string) => { value = next; } };
    const lab = defaults();
    lab.gnss = 'fix';
    lab.online = true;
    lab.partial = true;
    lab.controller = 'trackball';
    lab.touch = false;
    const prefs = powerSettings(store);
    const flags = (asleep = false) => prefs.current(core, asleep, lab);
    const current = (asleep = false) => capabilities(true, core, undefined, lab, flags(asleep));
    assert.equal(flags(), 0);
    assert.ok(current().enabled.includes('trackball'));
    assert.ok(!current().enabled.includes('buttons'));
    assert.ok(current().enabled.includes('partial-refresh'));
    assert.ok(current().denied.includes('touch'));
    assert.ok(current().enabled.includes('gnss'));
    lab.battery = 10;
    assert.equal(flags(), power.saving | power.sensorsOff);
    assert.ok(current().denied.includes('gnss'));
    assert.equal(current().check({requires: ['gnss'], optional: []}).compatible, false);
    assert.equal(current().app('Notes').compatible, true);
    lab.charging = true;
    assert.equal(flags(), power.charging);
    assert.ok(current().enabled.includes('gnss'));
    lab.charging = false;
    lab.battery = 11;
    assert.equal(flags(), 0);
    for (const service of ['wifi', 'timer', 'gnss'] as const) {
      assert.ok(current(true).denied.includes(service));
      assert.ok(current().enabled.includes(service));
    }
    assert.equal(value, null);
    prefs.toggle(14, true);
    prefs.toggle(13, true);
    assert.equal(value, '3');
    const rebooted = powerSettings(store);
    rebooted.toggle(13, true);
    assert.equal(rebooted.current(core, false, lab), power.blockSensors | power.sensorsOff);
    rebooted.toggle(14, false);
    assert.equal(rebooted.current(core, false, lab), power.error);
    assert.equal(value, '2');
    value = 'corrupt';
    assert.equal(powerSettings(store).current(core, false, lab), power.error | power.blockSensors | power.sensorsOff);
    const mismatch = powerSettings({getItem: () => '0', setItem() {}});
    mismatch.toggle(13, true);
    assert.equal(mismatch.current(core, false, lab), power.error | power.saver | power.saving | power.sensorsOff);
  });
}
