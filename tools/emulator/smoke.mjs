// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { limit, runDevice } from './console.mjs';
import { buildImage, cores, selectCore } from './flash.mjs';
import { parity } from './ui.mjs';
import { managerTest, managerSwitch } from './manager.mjs';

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
    await device.snapshot('up');
    await device.snapshot('up');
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

// Node only inspects the image and drives UART. No guest execution on the host.
async function applications(layout, path) {
  const { core, image } = layout;
  const sizes = {};
  for (const app of ['rust', 'go']) {
    const bytes = readFileSync('apps/' + app + '.wasm');
    const pkg = readFileSync(join(layout.build, 'apps', app + '.tasc'));
    assert.ok(image.includes(pkg), 'Missing embedded ' + app + ' package');
    assert.equal(pkg[4], 1);
    assert.ok(pkg.subarray(56, -32).equals(bytes));
    assert.ok(createHash('sha256').update(pkg.subarray(0, -32)).digest().equals(pkg.subarray(-32)));
    sizes[app] = bytes.length;
  }
  let note = '';
  await runDevice(layout, path, async device => {
    await device.snapshot('notes');
    for (const app of ['rust', 'go']) {
      const start = await device.snapshot('app-' + app);
      assert.equal(start.note, note);
      assert.deepEqual(start.package, { id: 'notes-' + app, revision: 1, requested: ['read', 'write'], access: 'write' });
      assert.deepEqual(start.wasm, { app, bytes: sizes[app], reads: 1, writes: 0 });
      const text = 'Caffè a Torino\n' + app + ' → ' + core + ' 🌍';
      const saved = await device.snapshot('save', text);
      assert.deepEqual(saved.wasm, { ...start.wasm, reads: 2, writes: 1 });
      assert.deepEqual((await device.snapshot('save', text)).wasm, saved.wasm);
      for (const invalid of ['app invalid', 'app ']) {
        device.send(invalid);
        await device.until('APP ERROR');
      }
      device.send('note set f4908080');
      await device.until('NOTE ERROR');
      const unchanged = await device.snapshot('notes');
      assert.equal(unchanged.note, text);
      assert.deepEqual(unchanged.wasm, saved.wasm);
      note = app === 'rust' ? 'R'.repeat(limit) : 'è'.repeat(limit / 2);
      const full = await device.snapshot('save', note);
      assert.deepEqual(full.wasm, { ...start.wasm, reads: 3, writes: 2 });
      const restricted = await device.snapshot('access-read');
      assert.equal(restricted.access, 'read');
      assert.equal(restricted.note, note);
      assert.ok(restricted.pixels !== full.pixels);
      device.send('access invalid');
      await device.until('ACCESS ERROR');
      device.send('write forbidden');
      await device.until('ACCESS DENIED');
      await assert.rejects(device.snapshot('save', 'blocked'), { code: 'READ_ONLY' });
      await assert.rejects(device.snapshot('clear'), { code: 'READ_ONLY' });
      const denied = await device.snapshot('notes');
      assert.equal(denied.note, note);
      assert.ok(denied.pixels === restricted.pixels);
      assert.deepEqual(denied.wasm, full.wasm);
      const other = await device.snapshot(app === 'go' ? 'app-rust' : 'app-go');
      assert.equal(other.access, 'write');
      assert.equal(other.note, note);
      assert.equal(other.pixels, full.pixels);
      assert.equal((await device.snapshot('reboot')).app, 'rust');
      const restored = await device.snapshot('notes');
      assert.equal(restored.note, note);
      assert.ok(restored.pixels === (app === 'rust' ? restricted : full).pixels);
      assert.equal((await device.snapshot('app-' + app)).access, 'read');
      await assert.rejects(device.snapshot('clear'), { code: 'READ_ONLY' });
      if (app === 'rust') assert.equal((await device.snapshot('access-write')).access, 'write');
      console.log('PASS', core, 'Core /', app, 'per-package read-only grant survives restart, edit and delete denied');
      console.log('PASS', core, 'Core /', app, 'Wasm, 3 guest rejections, UTF-8, readback, 512 B, app switch and reboot');
    }
  });
  await runDevice(layout, path, async device => {
    assert.equal((await device.snapshot('notes')).note, note);
    const restricted = await device.snapshot('app-go');
    assert.equal(restricted.note, note);
    assert.equal(restricted.access, 'read');
    await assert.rejects(device.snapshot('clear'), { code: 'READ_ONLY' });
    assert.equal((await device.snapshot('access-write')).access, 'write');
    const cleared = await device.snapshot('clear');
    assert.deepEqual(cleared.wasm, { app: 'go', bytes: sizes.go, reads: 2, writes: 1 });
    assert.equal((await device.snapshot('app-rust')).note, '');
    await device.snapshot('reboot');
    assert.equal((await device.snapshot('notes')).note, '');
    console.log('PASS', core, 'Go → Rust after cold boot and shared deletion');
    const heap = async () => {
      const { output } = await device.snapshot('status');
      const match = output.join('\n').match(/Heap free: (\d+) bytes/);
      assert.ok(match);
      return Number(match[1]);
    };
    const before = await heap();
    for (let i = 0; i < 5; i++) {
      await device.snapshot('app-go');
      await device.snapshot('app-rust');
    }
    const after = await heap();
    assert.ok(after >= before - 256, 'Heap declined across guest reloads');
    console.log('PASS', core, '10 guest switches, free heap', before, '→', after);
  });
}

// Compare the actual UART and raster produced by independent firmware images.
// Status contains a live heap reading, checked separately on every boot.
async function switchTest(layouts, path) {
  let contract;
  let note = '';
  let pixels;
  const first = 'Caffè a Torino\nGiovedì 08:30\nRust → Go 🌍';
  const second = 'è'.repeat(256);
  for (const [core, next] of [['rust', first], ['tinygo', second], ['rust', ''], ['tinygo', null]]) {
    await runDevice(layouts.get(core), path, async device => {
      const restored = await device.snapshot('notes');
      assert.equal(restored.note, note);
      if (pixels) assert.ok(pixels === restored.pixels, 'Note preview changed across cores');
      const trace = [];
      for (const key of ['home', 'down', 'open', 'up', 'back', 'down', 'up', 'splash', 'home']) {
        const state = await device.snapshot(key);
        trace.push([state.output, createHash('sha256').update(state.pixels).digest('hex')]);
      }
      if (contract) assert.deepEqual(trace, contract, 'Cores disagree on navigation or screen output');
      else contract = trace;
      console.log('PASS', core, 'loaded', Buffer.byteLength(note), 'bytes on shared test flash');
      if (next !== null) {
        if (next === first) {
          await device.snapshot('app-go');
          await device.snapshot('access-read');
          await device.snapshot('app-rust');
        }
        if (core === 'tinygo') {
          assert.equal((await device.snapshot('app-go')).access, 'read');
          await assert.rejects(device.snapshot('clear'), { code: 'READ_ONLY' });
          assert.equal((await device.snapshot('access-write')).access, 'write');
          console.log('PASS Rust → TinyGo preserved the Go package restriction');
        }
        const saved = await device.snapshot(next ? 'save' : 'clear', next);
        note = next;
        pixels = saved.pixels;
      }
    });
  }
  console.log('PASS Rust → TinyGo → Rust → TinyGo, same UART, pixels, NVS and deletion');
}

async function displaySwitch(layouts, path) {
  let expected = { size: 15, theme: 'system', saved: true };
  let previous;
  for (const core of ['rust', 'tinygo', 'rust']) {
    await runDevice(layouts.get(core), path, async device => {
      const note = await device.snapshot('notes');
      assert.deepEqual(note.display, expected);
      assert.equal(note.runtime.power, expected.theme === 'dark' ? 49 : 0);
      if (previous) {
        assert.equal(note.note, 'Shared note');
        assert.ok(note.pixels === previous.pixels, 'Display changed across Core switch');
      } else await device.snapshot('save', 'Shared note');
      if (expected.theme === 'light') return;
      await device.snapshot('power');
      const toggled = await device.snapshot('saver-toggle');
      assert.equal(toggled.runtime.power, core === 'rust' ? 49 : 0);
      assert.ok(toggled.runtime.saved);
      await device.snapshot('settings');
      if (core === 'rust') {
        await device.snapshot('text-prev');
        await device.snapshot('text-prev');
        expected = { size: 12, theme: 'dark', saved: true };
      } else {
        await device.snapshot('text-next');
        expected = { size: 14, theme: 'light', saved: true };
      }
      assert.deepEqual((await device.snapshot('theme-prev')).display, expected);
      previous = await device.snapshot('notes');
      assert.equal(previous.note, 'Shared note');
    });
  }
  console.log('PASS Settings, Power and Notes on shared flash across Rust → TinyGo → Rust');
}

const requested = process.argv[2] ?? 'both';
const uiOnly = process.argv[3] === 'ui';
const appsOnly = process.argv[3] === 'apps';
const managerOnly = process.argv[3] === 'manager';
const selected = requested === 'both' ? cores : [selectCore(requested)];
const folder = mkdtempSync(join(tmpdir(), 'tasc-'));
try {
  const layouts = new Map();
  for (const core of selected) {
    const layout = await buildImage(core);
    layouts.set(core, layout);
    if (!appsOnly && !managerOnly) await parity(layout, join(folder, core + '-ui.bin'));
    if (uiOnly) continue;
    if (!appsOnly) await managerTest(layout, join(folder, core + '-manager.bin'));
    if (managerOnly) continue;
    await applications(layout, join(folder, core + '-apps.bin'));
    if (appsOnly) continue;
    await persistence(run => runDevice(layout, join(folder, core + '.bin'), run));
    console.log('PASS independent suite for', core);
  }
  if (!managerOnly && !appsOnly && selected.length === 2) await displaySwitch(layouts, join(folder, 'display.bin'));
  if (!uiOnly && selected.length === 2) {
    if (!managerOnly) await switchTest(layouts, join(folder, 'switch.bin'));
    if (!appsOnly) await managerSwitch(layouts, join(folder, 'manager-switch.bin'));
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
