// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { adapters, board, describeDisplay, featureMask, resolveDevice, type BoardProfile } from '../firmware/drivers/device.ts';
import { defaults, mounted, samples } from './lab.ts';
import { capabilities, coreTimer } from './profile.ts';
import { startCore } from './wasm/driver.ts';

const read = (file: string) => readFileSync(new URL(file, import.meta.url));

test('panel capabilities stay distinct from simulated output and input', () => {
  const panel = describeDisplay(board);
  assert.match(panel.panel, /e-paper · 240 × 320/);
  assert.equal(panel.touch, 'Touch · CST328');
  assert.match(panel.palette, /Black and white · up to 4 gray levels/);
  assert.equal(panel.output, '1-bit black and white');
  const lcd = describeDisplay({ ...board, input: { ...board.input, touch: null },
    display: { ...board.display, technology: 'lcd', bits: 16, color: true, partialRefresh: false, grayLevels: 0 } });
  assert.equal(lcd.touch, 'No touch');
  assert.equal(lcd.palette, 'Color');
  assert.equal(lcd.output, '16-bit color');
  assert.equal(lcd.refresh, 'Full refresh');
});

test('the board owns capability limits and does not infer a physical revision or refresh time', () => {
  const panel: BoardProfile = { ...board, id: 'test-panel', supported: ['display', 'timer'] };
  const host = {
    enabled: (supported: number, ready: number, allowed: number) => supported & ready & allowed,
    missing: (enabled: number, required: number) => required & ~enabled,
  };
  const result = resolveDevice(panel, ['keyboard', 'timer'], ['keyboard'], host);
  assert.equal(result.enabled, 0);
  assert.deepEqual(result.unavailable, ['display', 'timer']);
  assert.deepEqual(result.notReady, ['display']);
  assert.deepEqual(result.denied, ['timer']);
  assert.equal(board.revision, null);
  assert.deepEqual(board.display.refreshMs, { full: null, partial: null });
  // The UART clock remains unavailable until the first time sample.
  assert.equal(featureMask([...adapters.qemu, 'clock']), featureMask(adapters.core));
  assert.equal(board.display.width * board.display.height * board.display.bits / 8, 9600);
  assert.equal(board.display.width * board.display.pitch, 47.04);
});

test('the hardware lab starts empty and can supply or withdraw synthetic readings', () => {
  const lab = defaults('Focus');
  const current = () => capabilities(true, undefined, undefined, lab);
  assert.deepEqual(current().enabled, adapters.cartridges);
  assert.deepEqual(samples(lab), { battery: null, gnss: null, network: 'offline' });
  assert.equal(mounted(lab), 'Focus');
  lab.cartridge = 'ejected';
  assert.equal(mounted(lab), null);
  lab.cartridge = 'essential';
  assert.equal(mounted(lab), 'Essential');
  lab.gnss = 'lost';
  lab.battery = 5;
  lab.online = true;
  assert.ok(current().enabled.includes('gnss'));
  assert.ok(current().enabled.includes('wifi'));
  assert.ok(current().enabled.includes('battery'));
  assert.deepEqual(samples(lab), { battery: { percent: 5, charging: false }, gnss: { fix: null }, network: 'online' });
  lab.gnss = 'fix';
  lab.charging = true;
  assert.equal(samples(lab).battery?.charging, true);
  assert.deepEqual(samples(lab).gnss?.fix, { latitude: 0, longitude: 0 });
  lab.sensors = false;
  assert.deepEqual(current().denied, ['gnss']);
  assert.equal(samples(lab).gnss, null);
  lab.online = false;
  assert.ok(current().notReady.includes('wifi'));
  assert.ok(!current().enabled.includes('wifi'));
  lab.storage = 'full';
  assert.equal(current().app('Notes').compatible, true);
  assert.equal(current().app('Notes').has('storage'), false);
  lab.timer = false;
  assert.deepEqual(current().app('Timer').missing, ['timer']);
});

test('the installed Timer and both simulator implementations agree on required features', () => {
  for (const id of ['timer', 'timer-go']) {
    const { requires, optional } = JSON.parse(read('../firmware/apps/' + id + '.json').toString());
    assert.deepEqual(coreTimer, { requires, optional });
  }
});

for (const kind of ['rust', 'tinygo'] as const) {
  test(kind + ' resolves readiness and policy failures without elevating the app grant', async () => {
    const lab = defaults();
    const core = await startCore(kind, undefined, new Uint8Array(read('wasm/' + kind + '.wasm')).buffer);
    const current = () => capabilities(true, core, undefined, lab);
    assert.deepEqual(current().enabled, adapters.core);
    assert.equal(current().app('Timer').compatible, true);
    lab.timer = false;
    assert.deepEqual(current().denied, ['timer']);
    assert.deepEqual(current().app('Timer').missing, ['timer']);
    assert.equal(current().app('Notes').compatible, true);
    lab.timer = true;
    lab.gnss = 'fix';
    assert.equal(current().app('Timer').has('gnss'), false);
    assert.equal(current().check({ requires: [], optional: ['gnss'] }).has('gnss'), true);
    assert.equal(capabilities(true, core, ['display'], lab).enabled.includes('gnss'), false);
    for (const storage of ['full', 'unavailable'] as const) {
      lab.storage = storage;
      assert.deepEqual(current().app('Notes').missing, ['storage']);
      assert.deepEqual(current().app('Timer').missing, ['storage']);
      assert.deepEqual(current().app('Settings').missing, []);
    }
    lab.storage = 'ready';
    assert.equal(capabilities(false, core, undefined, lab).app('Timer').compatible, false);
    assert.equal(current().app('Timer').compatible, true);
  });
}
