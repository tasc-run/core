// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspect, runDevice } from './console.mjs';
import { featureProbe } from './feature-probe.mjs';
import { createUI } from '../../simulator/wasm/ui.ts';
import { createPackage, maxModuleBytes } from '/project/apps/package.ts';

const rust = readFileSync('apps/rust.wasm');
const go = readFileSync('apps/go.wasm');
const manifest = JSON.parse(readFileSync('apps/rust.json'));
const id = 'field-notes';
const pkg = (revision, wasm, name = id, permissions = manifest.permissions) =>
  createPackage({ ...manifest, id: name, revision, permissions }, wasm);
const first = pkg(1, rust);
const second = pkg(2, go);
const deploy = (device, action, bytes) => device.manage(action, bytes, inspect(bytes).digest);
const note = 'Caffè a Torino\nGiovedì → 08:30';

async function stage(device, bytes, partial = false) {
  await device.pm(['update', id, bytes.length, inspect(second).digest].join(' '));
  for (let offset = 0; offset < bytes.length; offset += 384) {
    await device.pm('data ' + bytes.subarray(offset, offset + 384).toString('hex'));
    if (partial) return;
  }
}

// A valid Wasm module with the wrong Notes calling convention. The generic
// container inspector accepts the export names, the device must reject the VM.
function incompatible() {
  const wasm = Buffer.from(rust);
  const buffer = wasm.indexOf('buffer\0') + 7;
  const save = wasm.indexOf('save\0') + 5;
  assert.ok(buffer >= 7 && save >= 5 && wasm[buffer] < 128 && wasm[save] < 128);
  [wasm[buffer], wasm[save]] = [wasm[save], wasm[buffer]];
  return pkg(2, wasm);
}

function largestModule() {
  // A custom section, three-byte unsigned LEB size and an empty section name.
  const length = maxModuleBytes - rust.length - 4;
  return Buffer.concat([rust, Buffer.from([0, (length & 127) | 128, ((length >> 7) & 127) | 128, length >> 14]),
    Buffer.alloc(length)]);
}

async function eventTest(layout, path) {
  const timer = readFileSync('apps/timer.tasc');
  const upgrade = readFileSync('apps/timer-go.tasc');
  const render = await createUI(Uint8Array.from(readFileSync('/simulator/wasm/ui.wasm')).buffer);
  const checkFrame = frame => {
    assert.ok(frame.event && !frame.event.error);
    const expected = render.timer({ ...frame.event, writable: frame.event.access === 'write' }, frame.display.size);
    assert.ok(Buffer.from(frame.pixels, 'hex').equals(expected), 'Timer framebuffer mismatch');
  };
  await runDevice(layout, path, async device => {
    await device.snapshot('save', note);
    const initial = await deploy(device, 'install', timer);
    checkFrame(initial);
    assert.equal(initial.event.remaining, 1500);
    assert.equal(initial.event.access, 'read');
    assert.equal((await device.snapshot('up')).event.remaining, 900);
    await device.snapshot('reboot');
    assert.equal((await device.snapshot('timer')).event.remaining, 1500);
    assert.equal((await device.snapshot('event-write')).event.access, 'write');
    for (const size of [12, 14, 17, 15]) checkFrame(await device.snapshot('preview', { size }));
    await device.snapshot('up');
    assert.ok((await device.snapshot('open')).event.running);
    await new Promise(resolve => setTimeout(resolve, 1250));
    const paused = await device.snapshot('open');
    assert.ok(!paused.event.running && paused.event.remaining < 900);
    checkFrame(paused);
    const saved = paused.event.remaining;
    await device.snapshot('reboot');
    assert.equal((await device.snapshot('timer')).event.remaining, saved);
    const updated = await deploy(device, 'update', upgrade);
    checkFrame(updated);
    assert.equal(updated.event.remaining, saved);
    assert.equal(updated.event.access, 'read');
    assert.equal((await device.snapshot('reset')).event.remaining, 900);
    assert.equal((await device.snapshot('notes')).note, note);
  });
  await runDevice(layout, path, async device => {
    const restored = await device.manage('launch', 'timer');
    assert.equal(restored.event.access, 'read');
    assert.equal(restored.event.running, false);
    assert.ok(restored.event.remaining < 900);
    checkFrame(restored);
    await device.manage('remove', 'timer');
    assert.equal((await device.snapshot('timer')).event, undefined);
    assert.equal((await deploy(device, 'install', timer)).event.remaining, 1500);
    assert.equal((await device.snapshot('notes')).note, note);
  });
  console.log('PASS', layout.core, 'Timer Rust and Go packages, clock, frames, private state, grant reset, reboot and removal');
}

export async function managerTest(layout, path) {
  await eventTest(layout, path + '.events');
  const { core, build } = layout;
  const firmware = readFileSync(join(build, 'tasc.elf'));
  const boot = fn => runDevice(layout, path, fn);
  let frame;
  await boot(async device => {
    const start = await device.snapshot('notes');
    assert.equal(start.device.model, 'LILYGO T-Deck Pro');
    assert.deepEqual(start.device.enabled, ['display', 'keyboard', 'touch', 'storage', 'timer', 'epaper', 'monochrome']);
    assert.ok(start.device.supported.includes('gnss'));
    for (const [name, result] of [['display', 'enabled'], ['epaper', 'enabled'], ['monochrome', 'enabled'],
      ['grayscale', 'unavailable'], ['partial-refresh', 'unavailable'], ['color', 'unsupported'], ['gnss', 'unavailable'], ['unknown', 'unsupported']]) {
      device.send('feature ' + name);
      await device.until('FEATURE ' + name + ' ' + result);
    }
    const unavailable = createPackage({ ...manifest, id, revision: 3, requires: [...manifest.requires, 'gnss'] }, rust);
    await assert.rejects(deploy(device, 'install', unavailable), /Required feature unavailable: gnss/);
    const color = createPackage({ ...manifest, id, revision: 3, requires: [...manifest.requires, 'color'] }, rust);
    await assert.rejects(deploy(device, 'install', color), /Required feature unavailable: color/);
    const probe = createPackage({ ...manifest, id: 'probe', optional: ['keyboard', 'gnss', 'epaper', 'monochrome', 'color'] }, featureProbe(rust));
    const checked = await deploy(device, 'install', probe);
    assert.deepEqual(checked.apps.find(app => app.id === 'probe').optional, ['keyboard', 'gnss', 'epaper', 'monochrome', 'color']);
    assert.equal(checked.access, 'read');
    await device.manage('remove', Buffer.from('probe'));
    const legacy = createPackage({ format: 'tasc.app.v0', id: 'legacy', revision: 1,
      abi: manifest.abi, permissions: manifest.permissions }, rust);
    const oldApp = await deploy(device, 'install', legacy);
    assert.deepEqual(oldApp.apps.find(app => app.id === 'legacy').requires, ['display', 'storage']);
    await device.manage('remove', Buffer.from('legacy'));
    console.log('PASS', core, 'driver capabilities, v0 compatibility, v1 guest feature query and required GNSS denial');
    assert.deepEqual(start.apps.map(app => app.id), ['notes-rust', 'notes-go']);
    assert.equal(start.package.id, 'notes-rust');
    await assert.rejects(deploy(device, 'update', first), /not installed/);
    await assert.rejects(device.manage('install', first, inspect(second).digest), /changed/);
    const installed = await deploy(device, 'install', first);
    assert.equal(installed.apps.length, 3);
    assert.equal(installed.wasm.bytes, rust.length);
    assert.equal(installed.note, '');
    await assert.rejects(device.snapshot('save', note), { code: 'READ_ONLY' });
    await device.snapshot('access-write');
    frame = (await device.snapshot('save', note)).pixels;
    await assert.rejects(deploy(device, 'install', first), /already installed/);
    await assert.rejects(deploy(device, 'update', first), /higher revision/);
    await assert.rejects(deploy(device, 'update', unavailable), /Required feature unavailable: gnss/);
    await assert.rejects(deploy(device, 'update', incompatible()), /Incompatible Notes app/);
    const damaged = Buffer.from(second);
    damaged[60] ^= 1;
    await assert.rejects(device.manage('update', damaged, inspect(second).digest), /Invalid .tasc/);
    await stage(device, damaged);
    await assert.rejects(device.pm('commit'), /verification failed/);
    await stage(device, second, true);
    await assert.rejects(device.pm('commit'), /Incomplete/);
    await stage(device, second);
    await assert.rejects(device.pm('data ' + '00'.repeat(530)), /Invalid input/);
    await assert.rejects(device.pm('commit'), /Incomplete/);
    const old = await device.snapshot('notes');
    assert.equal(old.package.revision, 1);
    assert.equal(old.access, 'write');
    assert.equal(old.note, note);
    assert.ok(old.pixels === frame);
    console.log('PASS', core, 'live install, grant, duplicate, stale revision, wrong ABI, damaged SHA and incomplete transfers');
    await stage(device, second); // Terminate QEMU before committing the completed upload.
  });
  await boot(async device => {
    const restored = await device.manage('launch', id);
    assert.equal(restored.package.revision, 1);
    assert.equal(restored.access, 'write');
    assert.equal(restored.note, note);
    const updated = await deploy(device, 'update', second);
    assert.equal(updated.wasm.bytes, go.length);
    assert.equal(updated.note, note);
    // An update revokes write permission. The native status and caret change.
    assert.equal(updated.access, 'read');
    assert.ok(updated.pixels !== frame);
    await assert.rejects(device.snapshot('clear'), { code: 'READ_ONLY' });
    await assert.rejects(deploy(device, 'update', first), /higher revision/);
    await device.snapshot('reboot');
    const active = await device.manage('launch', id);
    assert.equal(active.package.revision, 2);
    assert.equal(active.access, 'read');
    assert.equal(active.note, note);
    assert.ok(active.pixels === updated.pixels);
    assert.ok((await device.snapshot('access-write')).pixels === frame);
    await device.snapshot('save', note + '!');
    const readOnly = await deploy(device, 'update', pkg(3, rust, id, ['notes.read']));
    assert.deepEqual(readOnly.package.requested, ['read']);
    await assert.rejects(device.snapshot('access-write'), /Unconfirmed permission/);
    await assert.rejects(device.snapshot('clear'), { code: 'READ_ONLY' });
    await device.manage('remove', id);
    await assert.rejects(device.manage('launch', id), /Cannot launch/);
    await assert.rejects(device.manage('remove', id), /not installed/);
    const replaced = await deploy(device, 'update', pkg(2, go, 'notes-rust'));
    assert.equal(replaced.apps.find(app => app.active).bundled, false);
    await device.manage('remove', 'notes-go');
    const empty = await device.manage('remove', 'notes-rust');
    assert.deepEqual(empty.apps, []);
    assert.equal(empty.package, null);
    assert.equal(empty.note, undefined);
    console.log('PASS', core, 'cold interruption recovery, Rust → Go update, grant reset, reboot, read-only manifest and uninstall');
  });
  await boot(async device => {
    const empty = await device.snapshot('notes');
    assert.deepEqual(empty.apps, []);
    assert.equal(empty.note, undefined);
    await assert.rejects(device.snapshot('clear'), { code: 'READ_ONLY' });
    const reinstalled = await deploy(device, 'install', first);
    assert.equal(reinstalled.note, note + '!');
    assert.equal(reinstalled.access, 'read');
    const name = 'a'.repeat(32);
    const largest = await deploy(device, 'install', pkg(1, largestModule(), name));
    assert.equal(largest.wasm.bytes, maxModuleBytes);
    const next = await deploy(device, 'update', pkg(2, largestModule(), name));
    assert.equal(next.wasm.bytes, maxModuleBytes);
    for (let i = 2; i < 8; ++i) await deploy(device, 'install', pkg(1, rust, 'slot-' + i));
    await assert.rejects(deploy(device, 'install', pkg(1, go, 'extra')), /storage full/);
    const full = await deploy(device, 'update', second);
    assert.equal(full.apps.length, 8);
    await device.manage('remove', name);
    assert.equal((await deploy(device, 'install', pkg(1, go, 'extra'))).apps.length, 8);
    const rebooted = await device.snapshot('reboot');
    assert.equal(rebooted.apps.length, 8);
    assert.equal(rebooted.package.id, id);
    assert.equal(rebooted.package.revision, 2);
    assert.equal((await device.snapshot('notes')).note, note + '!');
  });
  assert.ok(readFileSync(join(build, 'tasc.elf')).equals(firmware));
  assert.ok(readFileSync(path).subarray(0x10000, 0x110000).equals(layout.image.subarray(0x10000, 0x110000)));
  console.log('PASS', core, 'empty boot, reinstall, 65536-byte Wasm, eight slots, replacement, identical ELF and firmware partition');
}

export async function managerSwitch(layouts, path) {
  await runDevice(layouts.get('rust'), path, async device => {
    await deploy(device, 'install', first);
    await device.snapshot('access-write');
    await device.snapshot('save', note);
  });
  await runDevice(layouts.get('tinygo'), path, async device => {
    const restored = await device.manage('launch', id);
    assert.equal(restored.note, note);
    assert.equal(restored.access, 'write');
    await deploy(device, 'update', second);
  });
  await runDevice(layouts.get('rust'), path, async device => {
    const updated = await device.manage('launch', id);
    assert.equal(updated.package.revision, 2);
    assert.equal(updated.access, 'read');
    assert.equal(updated.note, note);
    await device.manage('remove', id);
  });
  await runDevice(layouts.get('tinygo'), path, async device => {
    assert.equal((await device.snapshot('notes')).note, note);
    await assert.rejects(device.manage('launch', id), /Cannot launch/);
  });
  console.log('PASS Rust install → TinyGo update → Rust uninstall → TinyGo cold boot on shared flash');
}
