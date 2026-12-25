// SPDX-License-Identifier: MPL-2.0
// Local QEMU only. Run both upgrade directions on disposable, protected flash.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { moveFocus, openWidgets } from '/simulator/core/widgets.ts';
import { createUI } from '/simulator/wasm/ui.ts';
import { inspect, runDevice } from './console.mjs';
import { buildImage, cores } from './flash.mjs';

assert.equal(process.env.TASC_FROZEN, '1');
const render = await createUI(Uint8Array.from(readFileSync('/simulator/wasm/ui.wasm')).buffer);
const layouts = await Promise.all(cores.map(core => buildImage(core)));
const hashes = () => layouts.flatMap(({ build }) =>
  ['qemu_flash.bin', 'tasc.bin', 'tasc.elf'].map(file =>
    createHash('sha256').update(readFileSync(join(build, file))).digest('hex')));
const before = hashes();
const item = 'TrailFox';
let frames = 0;

function release(id, revision) {
  const bytes = readFileSync('/examples/' + id + '/dist/' + id + (revision === 2 ? '-go' : '') + '.tasc');
  const info = inspect(bytes);
  assert.equal(info.id, id);
  assert.equal(info.revision, revision);
  assert.deepEqual(info.requested, id === 'pack' ? ['read', 'write'] : ['read']);
  return { id, revision, digest: info.digest, bytes };
}
const [pack, packGo] = [1, 2].map(n => release('pack', n));
const [units, unitsGo] = [1, 2].map(n => release('units', n));

// The browser guest runs independently of the QEMU guest. Discard its writes
// for read-only sessions, matching the device's temporary in-memory edits.
async function open(device, pkg, action, saved, access = 'read') {
  const { id, revision, digest, bytes } = pkg;
  const session = new Map(saved);
  const store = {
    getItem: key => session.get(key) ?? null,
    setItem(key, value) {
      session.set(key, value);
      if (access === 'write') saved.set(key, value);
    },
  };
  const app = await openWidgets(Uint8Array.from(bytes).buffer, digest, () => 0xfffff, store);
  const { title, columns } = app;
  const actions = app.buttons.map(b => b.action).join('');
  assert.equal(actions, id === 'pack' ? '<>NETDRXBK' : 'CB~S789K456W123T0.LM');
  let focus = 0;
  function check(frame, error = false) {
    const view = app.view();
    assert.ok(frame.device.enabled.includes('storage.protected'));
    assert.equal(frame.apps.find(a => a.id === id)?.revision, revision);
    assert.equal(frame.event?.id, id);
    assert.equal(frame.event.access, access);
    assert.equal(frame.event.error, error,
      id + ' v' + revision + ' action ' + actions[focus] + ' at frame ' + frames + ', ' + frame.event.ui.caption);
    assert.deepEqual(frame.event.ui, { title, columns, actions, focus, ...view });
    const pixels = render.widgets(app.descriptor, view.value, view.caption, focus, frame.display.size);
    assert.equal(pixels.length, 9600);
    assert.ok(Buffer.from(frame.pixels, 'hex').equals(pixels), id + ' bitmap mismatch at frame ' + frames);
    frames++;
  }
  check(action === 'launch' ? await device.manage(action, id) : await device.manage(action, bytes, digest));
  return {
    expect(caption, value) {
      assert.deepEqual(app.view(), { caption, value });
    },
    async permission(mode, denied = false) {
      if (!denied) access = mode;
      check(await device.snapshot('event-' + mode), denied);
    },
    async keys(sequence) {
      for (const key of sequence) {
        app.press(key);
        focus = actions.indexOf(key);
        check(await device.snapshot('key-' + key.charCodeAt(0)));
      }
    },
    async navigate(...steps) {
      for (const step of steps) {
        if (step === 'open') app.press(actions[focus]);
        else focus = moveFocus(app, focus, step);
        check(await device.snapshot(step));
      }
    },
    async copy() {
      const expected = app.copy();
      const frame = await device.snapshot('copy');
      check(frame);
      assert.equal(frame.clipboard, expected);
      return expected;
    },
    async paste(text, internal = false) {
      app.paste(text);
      check(await device.snapshot('paste', internal ? undefined : text));
    },
    async emptyClipboard() { check(await device.snapshot('paste'), true); },
  };
}

async function convert(device, pkg, action, saved) {
  const app = await open(device, pkg, action, saved);
  app.expect('0 km > mi', '0 mi');
  await app.permission('write', true);
  await app.navigate('left', 'up', 'right', 'down', 'open');
  await app.keys('32TS');
  app.expect('32 F > C', '0 C');
  await app.keys('C40~T');
  app.expect('-40 C > F', '-40 F');
  await app.keys('C10W');
  app.expect('10 kg > lb', '22.046 lb');
  await app.keys('L');
  app.expect('10 L > gal', '2.642 gal');
  await app.keys('M');
  app.expect('10 m > ft', '32.808 ft');
  await app.keys('K');
  app.expect('10 km > mi', '6.214 mi');
  await app.paste('bad!');
  app.expect('10 km > mi', 'Invalid input');
  await app.keys('K');
  app.expect('10 km > mi', '6.214 mi');
  assert.equal(await app.copy(), '6.214');
}

async function capacity(list) {
  for (let i = 2; i <= 16; i++) {
    await list.keys('N');
    await list.paste('Item' + i);
    await list.keys('K');
  }
  await list.keys('N');
  list.expect('List full / 16', 'Item16');
  await list.keys('T>RKDK');
  list.expect('01 [ ] 00/15 packed', 'Item2');
  await list.keys('N');
  await list.paste('Item17');
  await list.keys('KT');
  list.expect('16 [x] 01/16 packed', 'Item17');
}

async function verify(first, second, path, key) {
  const saved = new Map();
  async function boot(layout, test) {
    await runDevice(layout, path, test, key);
    const flash = readFileSync(path);
    assert.ok(flash.subarray(0x10000, 0x110000).equals(layout.image.subarray(0x10000, 0x110000)));
    const data = Buffer.concat([flash.subarray(0x9000, 0xf000), flash.subarray(0x220000)]);
    // Pack interprets the first eight ASCII bytes as a little-endian i64.
    // SQLite serializes that integer in big-endian order on disk.
    for (const marker of [item, Buffer.from(item).reverse(), 'GhostRow', 'SQLite format 3', key, key.toString('hex')])
      assert.ok(!data.includes(marker), 'Plaintext in protected device storage');
  }
  await boot(first, async device => {
    let list = await open(device, pack, 'install', saved);
    list.expect('Empty list / New', '_');
    await list.navigate('down', 'open');
    await list.paste('GhostRow');
    await list.keys('K');
    list.expect('01 [ ] 00/01 packed', 'GhostRow');
    await capacity(list);
    await list.copy();
    await device.snapshot('reboot');
    list = await open(device, pack, 'launch', saved);
    list.expect('Empty list / New', '_');
    await list.emptyClipboard();
    await list.permission('write');
    await list.keys('NK');
    list.expect('Item / required', '_');
    await list.paste(item);
    await list.paste('12345678');
    await list.paste('9');
    list.expect('Item / max 16', item + '12345678');
    await list.keys('XN');
    await list.paste(item);
    await list.keys('KT');
    list.expect('01 [x] 01/01 packed', item);
    await convert(device, units, 'install', saved);
    list = await open(device, pack, 'launch', saved, 'write');
    await list.keys('N');
    await list.paste('6.214', true);
    await list.keys('K');
    list.expect('02 [ ] 01/02 packed', '6.214');
    assert.equal(await list.copy(), '6.214');
    const converter = await open(device, units, 'launch', saved);
    await converter.paste('6.214', true);
    converter.expect('6.214 km > mi', '3.861 mi');
    assert.equal(await converter.copy(), '3.861');
  });
  await boot(second, async device => {
    let list = await open(device, pack, 'launch', saved, 'write');
    list.expect('01 [x] 01/02 packed', item);
    await list.keys('<');
    list.expect('02 [ ] 01/02 packed', '6.214');
    await convert(device, unitsGo, 'update', saved);
    list = await open(device, packGo, 'update', saved);
    list.expect('01 [x] 01/02 packed', item);
    await list.permission('write');
    await list.keys('RX');
    list.expect('01 [x] 01/02 packed', item);
    await list.keys('RK>');
    list.expect('02 [ ] 00/02 packed', '6.214');
    await list.keys('DXDK');
    list.expect('01 [ ] 00/01 packed', item);
    await list.keys('E');
    await list.paste('6.214', true);
    list.expect('Item / OK save', item + '6.214');
    await list.keys('BBBBB');
    await list.paste('2');
    await list.keys('KT');
    list.expect('01 [x] 01/01 packed', item + '2');
    await list.permission('read');
    await list.keys('T');
    list.expect('01 [ ] 00/01 packed', item + '2');
  });
  await boot(first, async device => {
    const list = await open(device, packGo, 'launch', saved);
    list.expect('01 [x] 01/01 packed', item + '2');
    await list.permission('write');
    await capacity(list);
  });
  // Start a fresh emulator on the same protected flash. In addition to the
  // warm reboot above, verify that no in-memory state is needed for any row.
  await boot(first, async device => {
    const full = await open(device, packGo, 'launch', saved, 'write');
    for (let position = 1; position <= 16; position++) {
      if (position > 1) await full.keys('>');
      const prefix = String(position).padStart(2, '0');
      full.expect(prefix + (position === 16 ? ' [x]' : ' [ ]') + ' 01/16 packed', 'Item' + (position + 1));
    }
    await full.keys('><');
    full.expect('16 [x] 01/16 packed', 'Item17');
    await convert(device, unitsGo, 'launch', saved);
  });
  console.log(first.core + ' → ' + second.core + ' → ' + first.core + ': Pack and Units v1 → v2 OK');
}

const folder = mkdtempSync(join(tmpdir(), 'tasc-travel-'));
try {
  for (const [first, second] of [layouts, [...layouts].reverse()]) {
    const key = randomBytes(32);
    try { await verify(first, second, join(folder, first.core + '.bin'), key); }
    finally { key.fill(0); }
  }
  assert.deepEqual(hashes(), before);
  console.log(frames + ' matching native and browser frames, clipboard, permissions, protected storage, frozen images and ELF OK');
} finally { rmSync(folder, { recursive: true, force: true }); }
