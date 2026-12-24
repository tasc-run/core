// SPDX-License-Identifier: MPL-2.0
// Exercise both releases on disposable flash using only frozen QEMU images.
// Run inside the firmware container with /examples and /simulator mounted.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPackage, parsePackage } from '/project/apps/package.ts';
import { eventQueries } from '/simulator/core/query.ts';
import { createUI } from '/simulator/wasm/ui.ts';
import { runDevice } from './console.mjs';

const render = await createUI(Uint8Array.from(readFileSync('/simulator/wasm/ui.wasm')).buffer);
const id = 'calculator';
const actions = 'CB~/789*456-123+0.%=';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function release(filename, revision) {
  const bytes = readFileSync('/examples/calculator/dist/' + filename);
  const pkg = parsePackage(bytes);
  assert.equal(pkg.manifest.id, id);
  assert.equal(pkg.manifest.revision, revision);
  assert.deepEqual(pkg.manifest.permissions, ['data.read', 'data.write']);
  return { ...pkg, bytes };
}

const rust = release('calculator.tasc', 5);
const go = release('calculator-go.tasc', 6);

// Use a higher revision with a valid package digest. The guest descriptor
// itself must fail the firmware preflight before replacing the running VM.
function badUpdates(app) {
  const offset = app.wasm.indexOf('TUI1');
  assert.ok(offset >= 0 && offset === app.wasm.lastIndexOf('TUI1'));
  const manifest = { ...app.manifest, revision: app.manifest.revision + 1 };
  return [
    [4, 0],                         // zero columns
    [5, 21],                        // count exceeds the layout capacity
    [30, app.wasm[offset + 24]],     // second action duplicates the first
  ].map(([field, value]) => {
    const wasm = Buffer.from(app.wasm);
    wasm[offset + field] = value;
    return createPackage(manifest, wasm);
  });
}

// Run the browser copy independently so a wrong QEMU value cannot become
// its own rendering oracle. Only the two trusted example files run here.
function reference(release, saved) {
  const queries = eventQueries(() => guest);
  const guest = new WebAssembly.Instance(new WebAssembly.Module(release.wasm), { tasc: { query: queries.query } }).exports;
  guest._initialize?.();
  const memory = Buffer.from(guest.memory.buffer);
  const data = memory.subarray(guest.tasc_data(), guest.tasc_data() + 512);
  if (saved) data.set(saved);
  queries.beginEvent();
  let state = guest.tasc_event(0, 0, 0);
  let writable = false;
  const pointer = guest.tasc_ui();
  const descriptor = memory.subarray(pointer, pointer + 144);
  function field(index) {
    const start = guest.tasc_view(state, index);
    const end = memory.indexOf(0, start);
    assert.ok(start > 0 && end >= start && end - start <= (index === 3 ? 16 : 20));
    return memory.toString('ascii', start, end);
  }
  return {
    data,
    grant() { writable = true; },
    action(event, text = '') {
      const clip = memory.subarray(guest.tasc_clipboard(), guest.tasc_clipboard() + 32);
      clip.fill(0);
      clip.write(text);
      queries.beginEvent();
      state = guest.tasc_event(event, 0, state);
      clip.fill(0);
    },
    press(key) {
      queries.beginEvent();
      state = guest.tasc_event(7, key.charCodeAt(0), state);
    },
    check(frame, focus) {
      const ui = frame.event?.ui;
      assert.equal(frame.event?.id, id);
      assert.equal(frame.event.access, writable ? 'write' : 'read');
      assert.equal(frame.apps.find(app => app.id === id)?.revision, release.manifest.revision);
      assert.equal(ui?.title, 'Calculator');
      assert.equal(ui.columns, 4);
      assert.equal(ui.actions, actions);
      assert.equal(ui.focus, focus);
      assert.equal(ui.value, field(3));
      assert.equal(ui.caption, field(4));
      const expected = render.widgets(descriptor, ui.value, ui.caption, focus, frame.display.size);
      const actual = Buffer.from(frame.pixels, 'hex');
      assert.equal(actual.length, 9600);
      assert.ok(actual.equals(expected), 'Calculator bitmap differs at byte ' +
        actual.findIndex((byte, i) => byte !== expected[i]));
    },
  };
}

async function verify(core, path) {
  const build = join('build', core);
  const file = name => readFileSync(join(build, name));
  const image = file('qemu_flash.bin');
  const bin = file('tasc.bin');
  const elf = file('tasc.elf');
  const layout = { core, build, image };
  assert.ok(image.subarray(0x10000, 0x10000 + bin.length).equals(bin), 'Stale QEMU image');
  let frames = 0;
  function unchanged() {
    assert.ok(file('tasc.bin').equals(bin), 'Firmware binary changed');
    assert.ok(file('tasc.elf').equals(elf), 'ELF changed');
    assert.ok(file('qemu_flash.bin').equals(image), 'Pristine image changed');
    assert.ok(readFileSync(path).subarray(0x10000, 0x110000).equals(image.subarray(0x10000, 0x110000)),
      'Running firmware partition changed');
  }
  await runDevice(layout, path, async device => {
    assert.ok(!(await device.snapshot('home')).apps.some(app => app.id === id));
    let history;
    for (const app of [rust, go]) {
      const ref = reference(app, history);
      let focus = 0;
      function check(frame) {
        ref.check(frame, focus);
        frames++;
        return frame.event.ui;
      }
      check(await device.manage(app === rust ? 'install' : 'update', app.bytes, app.digest));
      unchanged();
      if (app === go) {
        ref.action(8);
        const entry = check(await device.snapshot('older'));
        assert.equal(entry.caption, '12 + 3');
        assert.equal(entry.value, '15');
        ref.action(9);
        check(await device.snapshot('newer'));
      }
      ref.grant();
      check(await device.snapshot('event-write'));
      const home = await device.snapshot('home');
      assert.equal(home.runtime.page, 'Home');
      assert.equal(home.runtime.selection, 4);
      assert.equal(home.launcher, 'Calculator');
      assert.ok(home.output.includes('> Calculator'));
      assert.ok(Buffer.from(home.pixels, 'hex').equals(render.launcher(4, home.display.size, 'Calculator')));
      frames++;
      check(await device.snapshot('open'));
      for (const [command, index] of [['right', 1], ['down', 5], ['open', 5], ['up', 1], ['left', 0], ['open', 0]]) {
        focus = index;
        if (command === 'open') ref.press(actions[focus]);
        check(await device.snapshot(command));
      }
      for (const [sequence, expected] of [['6*7=', '42'], ['C0.1+0.2=', '0.3'], ['C9/0=', 'Error'], ['5+7=', '12']]) {
        let view;
        for (const key of sequence) {
          focus = actions.indexOf(key);
          ref.press(key);
          view = check(await device.snapshot('key-' + key.charCodeAt(0)));
        }
        assert.equal(view.value, expected);
      }
      for (const bytes of badUpdates(app)) {
        await assert.rejects(device.manage('update', bytes, parsePackage(bytes).digest), /Incompatible event app/);
        assert.equal(check(await device.snapshot('frame')).value, '12');
      }
      // A raw UART action absent from the compiled grid must be inert.
      device.send('key-88');
      const invalid = await device.snapshot('frame');
      assert.ok(invalid.event.error);
      check(invalid);
      for (const key of '+3=') {
        focus = actions.indexOf(key);
        ref.press(key);
        check(await device.snapshot('key-' + key.charCodeAt(0)));
      }
      history = Buffer.from(ref.data);
      ref.action(12);
      const copied = await device.snapshot('copy');
      check(copied);
      assert.equal(copied.clipboard, '15');
      ref.action(13, '-3,25');
      assert.equal(check(await device.snapshot('paste', '-3,25')).value, '-3.25');
      ref.action(13, '15');
      assert.equal(check(await device.snapshot('paste')).value, '15');
    }
    const rebooted = await device.snapshot('reboot');
    assert.equal(rebooted.apps.find(app => app.id === id)?.revision, 6);
    const launched = await device.manage('launch', id);
    const restored = reference(go, history);
    restored.grant();
    restored.check(launched, 0);
    frames++;
    assert.equal(launched.event.ui.value, '0');
    for (const [command, code, result] of [['older', 8, '15'], ['recall', 10, '15'], ['erase-history', 11], ['older', 8, '0']]) {
      restored.action(code);
      const frame = await device.snapshot(command);
      restored.check(frame, 0);
      if (result) assert.equal(frame.event.ui.value, result);
      frames++;
    }
    await device.snapshot('reboot');
    await device.manage('launch', id);
    assert.equal((await device.snapshot('older')).event.ui.caption, 'No history');
    unchanged();
    const removed = await device.manage('remove', id);
    assert.ok(!removed.apps.some(app => app.id === id));
    assert.ok(!(await device.snapshot('reboot')).apps.some(app => app.id === id));
  });
  unchanged();
  console.log('PASS', core, 'Calculator Rust → Go, Home, arithmetic, rejected layouts, input, clipboard, private history, update, reboot, erase, removal,',
    frames, 'matching frames. Unchanged firmware SHA-256', sha(bin), 'ELF', sha(elf));
}

const folder = mkdtempSync(join(tmpdir(), 'tasc-widgets-'));
try {
  for (const core of ['rust', 'tinygo']) await verify(core, join(folder, core + '.bin'));
} finally {
  rmSync(folder, { recursive: true, force: true });
}
