// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { limit, runDevice } from './console.mjs';
import { buildImage } from './flash.mjs';

async function navigation(device) {
  const frames = new Set();
  for (const [command, expected] of [
    ['home', '> Status'], ['down', '> About'], ['open', 'About'],
    ['back', 'Home'], ['up', '> Status'], ['status', 'Storage: ready'],
    ['splash', 'tasc.'], ['home', 'Home'],
  ]) {
    const { output, pixels } = await device.snapshot(command);
    assert.ok(output.includes(expected), 'Unexpected response to ' + command);
    assert.ok(new Set(pixels).size > 1, 'Empty frame');
    frames.add(pixels);
  }
  assert.ok(frames.size >= 5);
  assert.ok((await device.snapshot('reboot')).boot.includes('Home'));
  console.log('PASS matching ELF, boot, NVS, heap, serial input, five screen states and reboot');
}

async function persistence(boot) {
  const sample = 'Caffè a Torino\nOre 08:30\nreboot\n🌍';
  let empty, saved;
  await boot(async device => {
    await navigation(device);
    await device.snapshot('up');
    empty = await device.snapshot('open');
    assert.equal(empty.note, '');
    saved = await device.snapshot('save', sample);
    assert.notEqual(saved.pixels, empty.pixels);
    for (const invalid of ['0', 'gg', '00', '1f', '7f', 'c29f', 'c080', 'e282',
      'eda080', 'f4908080', '61'.repeat(limit + 1)]) {
      device.send('note set ' + invalid);
      await device.until('NOTE ERROR');
    }
    assert.equal((await device.snapshot('notes')).note, sample);
    console.log('PASS malformed hex, controls, invalid UTF-8 and overflow rejected');
    await device.snapshot('reboot');
    const restored = await device.snapshot('notes');
    assert.equal(restored.note, sample);
    assert.ok(restored.pixels === saved.pixels);
    console.log('PASS UTF-8 bytes and framebuffer match after esp_restart');
  });
  await boot(async device => {
    const restored = await device.snapshot('notes');
    assert.equal(restored.note, sample);
    assert.ok(restored.pixels === saved.pixels);
    console.log('PASS same bytes and framebuffer in a new QEMU process');
    const full = 'à'.repeat(limit / 2);
    await device.snapshot('save', full);
    await device.snapshot('reboot');
    assert.equal((await device.snapshot('notes')).note, full);
    await device.snapshot('clear');
  });
  await boot(async device => {
    const cleared = await device.snapshot('notes');
    assert.equal(cleared.note, '');
    assert.ok(cleared.pixels === empty.pixels);
    console.log('PASS 512-byte edit survived restart and clear survived cold boot');
  });
}

const layout = buildImage('build');
const folder = mkdtempSync(join(tmpdir(), 'tasc-'));
try {
  await persistence(run => runDevice('build', layout, join(folder, 'smoke.bin'), run));
} finally {
  rmSync(folder, { recursive: true, force: true });
}
