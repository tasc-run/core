// SPDX-License-Identifier: MPL-2.0
// Compare frames from a running firmware image with the actual browser builds.
// Use disposable flash and in-memory browser storage only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runDevice } from './console.mjs';
import { startCore } from '../../simulator/wasm/driver.ts';
import { createUI } from '../../simulator/wasm/ui.ts';

function binary(name) {
  return readFileSync(new URL('../../simulator/wasm/' + name + '.wasm', import.meta.url));
}

export async function parity(layout, path) {
  const { core } = layout;
  const render = await createUI(Uint8Array.from(binary('ui')).buffer);
  let stored = null;
  const simulator = await startCore(core, {
    getItem: () => stored,
    setItem: (_, value) => { stored = value; },
  }, Uint8Array.from(binary(core)).buffer);
  let frames = 0;
  function compare(frame, phase, edit) {
    const { note, page } = simulator.state;
    assert.equal(page, 'Notes');
    if (!edit) assert.equal(frame.note, note);
    const pixels = render({ saved: note, text: note, ...edit, writable: frame.access === 'write' });
    assert.ok(pixels && pixels.length === 9600);
    const actual = Buffer.from(frame.pixels, 'hex');
    assert.ok(actual.equals(pixels), core + ': UI mismatch during ' + phase +
      ' at byte ' + actual.findIndex((byte, i) => byte !== pixels[i]));
    frames++;
  }
  await runDevice(layout, path, async device => {
    // Both builds draw the same data. The live browser supplies its own
    // runtime details instead of displaying invented firmware measurements.
    let preferences = 0;
    let display = { size: 15, theme: 'system', saved: true };
    async function system(key, size) {
      if (key === 'preview') display.size = size;
      const state = key === 'preview' ? simulator.state : simulator.command(key, action => {
        if (action === 13 || action === 14) preferences ^= action === 13 ? 1 : 2;
        else Object.assign(display, render.adjust(action, display.size, display.theme));
      });
      const frame = await device.snapshot(key, key === 'preview' ? { size } : undefined);
      assert.deepEqual(frame.display, display);
      assert.equal(frame.runtime.page, state.page);
      assert.equal(frame.runtime.selection, state.selection);
      const power = simulator.power(preferences | (state.page === 'Sleep' ? 4 : 0), 0xffffffff);
      assert.equal(frame.runtime.power, power);
      assert.ok(frame.runtime.saved);
      if (state.page === 'Notes') {
        compare(frame, 'open from Home', { size: display.size });
        return;
      }
      let data;
      if (state.page === 'Status') {
        const heap = frame.output.find(s => s.startsWith('Heap free: '))?.match(/(\d+) bytes/);
        const target = frame.output.find(s => s.startsWith('Target: '));
        assert.ok(heap && target);
        data = { detail: heap[1] + ' B', target: target.slice(8) };
      } else if (state.page === 'About') {
        const index = frame.output.indexOf('About');
        assert.ok(index >= 0);
        data = { detail: frame.output[index + 1], target: 'esp32s3' };
      }
      const reference = state.page === 'Device'
        ? render.device(state.selection, display.size, 0x17fff, 0x302f, 0x302f)
        : state.page === 'Power' ? render.power(state.selection, display.size, power, 0xffffffff)
        : state.page === 'Sleep' ? render.sleep(display.size)
        : render.system(state, display.size, data, display);
      const actual = Buffer.from(frame.pixels, 'hex');
      if (display.theme === 'dark') for (let i = 0; i < actual.length; i++) actual[i] ^= 255;
      assert.ok(actual.equals(reference), core + ': ' + state.page + ' at ' + display.size + ' after ' + key);
      frames++;
    }
    await system('splash', 15);
    await system('home', 15);
    for (const size of [12, 14, 17, 15]) {
      for (const key of ['preview', 'status', 'back', 'down', 'open', 'back', 'down', 'open', 'home',
                         'down', 'open', 'down', 'back', 'down', 'down', 'down'])
        await system(key, size);
    }
    for (const key of ['up', 'up', 'up', 'open', 'open', 'down', 'open', 'theme-next', 'home', 'reboot',
                       'settings', 'theme-next', 'text-prev', 'back']) await system(key);
    assert.deepEqual(display, { size: 15, theme: 'system', saved: true });
    for (const size of [12, 14, 17, 15]) {
      for (const key of ['preview', 'settings', 'down', 'down', 'open', 'right', 'down', 'open', 'down',
                         'back', 'down', 'open', 'open', 'down', 'open', 'down', 'open', 'wake', 'power',
                         'saver-toggle', 'sensors-toggle', 'back', 'home']) await system(key, size);
    }
    await system('power');
    await system('open');
    await system('reboot');
    await system('power');
    await system('open');
    await system('home');
    const open = async () => {
      simulator.command('notes');
      return device.snapshot('notes');
    };
    const preview = async (text, start = text.length, end = text.length, size = 15) => {
      const frame = await device.snapshot('preview', {
        text, size, start: Buffer.byteLength(text.slice(0, start)), end: Buffer.byteLength(text.slice(0, end)),
      });
      compare(frame, 'draft / selection', { text, start, end, size });
      return frame.pixels;
    };
    compare(await open(), 'empty');
    const text = 'Caffè a Torino\nOre 08:30\nGo → Rust';
    const sizes = new Set();
    for (const size of [12, 14, 17, 15]) sizes.add(await preview(text, 4, 5, size));
    assert.equal(sizes.size, 4);
    const last = await preview(text);
    assert.ok(await preview(text, 4, 5) !== last);
    assert.ok(await preview(text, 1, 1) !== last);
    simulator.command('back');
    await device.snapshot('back');
    assert.equal(simulator.state.page, 'Home');
    compare(await open(), 'discard');
    simulator.save(text);
    const saved = await device.snapshot('save', text);
    compare(saved, 'saved');
    assert.ok(saved.pixels !== last);
    await preview('');
    await preview('123456789012345678\n'.repeat(10) + 'fine');
    const full = 'è'.repeat(256);
    await preview(full);
    await preview(full, 0, 0);
    simulator.save(full);
    compare(await device.snapshot('save', full), 'full');
    assert.throws(() => simulator.save(full + 'a'));
    await assert.rejects(device.snapshot('save', full + 'a'));
    simulator.command('reboot');
    await device.snapshot('reboot');
    compare(await open(), 'restart');
    compare(await device.snapshot('access-read'), 'read only');
    await assert.rejects(device.snapshot('preview', { text, start: 0, end: 0 }), { code: 'READ_ONLY' });
    compare(await device.snapshot('access-write'), 'restored access');
    simulator.save('');
    compare(await device.snapshot('clear'), 'clear');
    simulator.command('home');
    const home = await device.snapshot('home');
    assert.ok(home.output.includes(simulator.state.page) && simulator.state.page === 'Home');
  });
  console.log('PASS', core, 'System UI: ' + frames + ' identical 9600-byte frames in simulator and QEMU');
}
