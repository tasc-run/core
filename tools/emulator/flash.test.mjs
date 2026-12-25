// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { prepareFlash, qemuCommand, selectCore } from './flash.mjs';

test('frozen QEMU bypasses the IDF build and keeps virtual fuses out of the build tree', t => {
  const folder = mkdtempSync(join(tmpdir(), 'tasc-frozen-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, 'device.bin');
  const args = qemuCommand('build/rust', path, true);
  assert.equal(args[0], 'qemu-system-xtensa');
  assert.deepEqual(args.slice(-2), ['-nic', 'none']);
  assert.ok(!args.some(v => v.includes('build/rust')));
  const defaults = Buffer.alloc(1024);
  defaults[38] = 0x0c;
  assert.deepEqual(readFileSync(path + '.efuse'), defaults);
  defaults[1] = 42;
  writeFileSync(path + '.efuse', defaults);
  assert.deepEqual(qemuCommand('build/rust', path, true), args);
  assert.deepEqual(readFileSync(path + '.efuse'), defaults);
  assert.equal(qemuCommand('build/rust', path, false)[0], 'idf.py');
});

test('only explicit core names can be used as build paths', () => {
  assert.equal(selectCore('rust'), 'rust');
  assert.equal(selectCore('tinygo'), 'tinygo');
  for (const invalid of ['', 'cpp', '../rust', 'tinygo/../rust', 'Rust', null]) {
    assert.throws(() => selectCore(invalid), /Expected Core/);
  }
});

// The five ESP-IDF tables, including their checksum records. These fixtures
// contain no firmware or user data and need no SDK to run.
function image(layout = 'organizer') {
  const flash = Buffer.alloc(0x400000, 0xff);
  const common = [
    'aa50010200900000006000006e76730000000000000000000000000000000000',
    'aa50010100f00000001000007068795f696e6974000000000000000000000000',
    'aa5000000000010000001000666163746f727900000000000000000000000000',
  ];
  if (layout !== 'factory') common.push('aa50014000001100000011006170707300000000000000000000000000000000');
  if (['appdb', 'appblocks', 'organizer'].includes(layout))
    common.push('aa50014100002200000004006170706462000000000000000000000000000000');
  if (layout === 'appblocks' || layout === 'organizer')
    common.push('aa5001420000260000001800617070626c6f636b730000000000000000000000');
  if (layout === 'organizer') common.push('aa50014300003e00000002006f7267616e697a65720000000000000000000000');
  const checksum = {
    factory: 'f4ad4f4538564b5d7435b62c75b69524',
    apps: 'eff8a121ec3fea19ac809ea6aaf3ca9e',
    appdb: '5392af66a5a8a74e9d8323a8946109a9',
    appblocks: 'e3415b2bcd59f9561305722153161b35',
    organizer: 'e69fbdd35c3a4f27d6fb17d829f302ac',
  };
  common.push('ebebffffffffffffffffffffffffffff', checksum[layout]);
  Buffer.from(common.join(''), 'hex').copy(flash, 0x8000);
  return flash;
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tasc-flash-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'device.bin');
  return { path, layout: { image: image() } };
}

test('preserve NVS, all package banks, legacy snapshots and database zones across Core changes', t => {
  const { path, layout } = fixture(t);
  prepareFlash(layout, path);
  const previous = readFileSync(path);
  assert.ok(previous.equals(layout.image));
  previous.fill(0x42, 0x9000, 0xf000);
  previous.fill(0x55, 0x110000, 0x220000);
  previous.fill(0x99, 0x220000, 0x260000);
  previous.fill(0x7e, 0x260000, 0x3e0000);
  previous.fill(0x12, 0x3e0000);
  writeFileSync(path, previous);
  const inode = statSync(path).ino;
  prepareFlash(layout, path);
  assert.equal(statSync(path).ino, inode);
  const next = image();
  for (const index of [0, 0x8fff, 0xf000, 0x10ffff]) {
    next[index] = previous[index] = 0x21;
  }
  prepareFlash({ image: next }, path);
  assert.ok(readFileSync(path).equals(previous));
  assert.equal(next[0x9000], 0xff);
  assert.equal(next[0x110000], 0xff);
  assert.equal(next[0x220000], 0xff);
  assert.equal(next[0x260000], 0xff);
  assert.equal(next[0x3e0000], 0xff);
  assert.equal(existsSync(path + '.pre-organizer'), false);
  assert.equal(existsSync(path + '.pre-appblocks'), false);
  assert.equal(existsSync(path + '.pre-appdb'), false);
  assert.equal(existsSync(path + '.pre-apps'), false);
});

test('append block storage once without moving NVS, apps or legacy database banks', t => {
  const { path, layout } = fixture(t);
  const previous = image('appdb');
  previous.fill(0x18, 0x9000, 0xf000);
  previous.fill(0x51, 0x110000, 0x220000);
  previous.fill(0xb4, 0x220000, 0x260000);
  previous[0x10000] = 0x43;
  writeFileSync(path, previous);
  prepareFlash(layout, path);
  const expected = image();
  previous.copy(expected, 0x9000, 0x9000, 0xf000);
  previous.copy(expected, 0x110000, 0x110000, 0x260000);
  assert.ok(readFileSync(path).equals(expected));
  assert.equal(statSync(path + '.pre-appblocks').mode & 0o777, 0o600);
  prepareFlash(layout, path);
  assert.ok(readFileSync(path + '.pre-appblocks').equals(previous));
  assert.equal(existsSync(path + '.pre-appdb'), false);
  assert.equal(existsSync(path + '.pre-apps'), false);
});

test('block storage migration refuses nonblank space or an existing backup atomically', t => {
  const { path, layout } = fixture(t);
  const previous = image('appdb');
  for (const index of [0x260000, 0x320000, 0x3dffff]) {
    previous[index] = 0;
    writeFileSync(path, previous);
    assert.throws(() => prepareFlash(layout, path), /Incompatible flash/);
    assert.ok(readFileSync(path).equals(previous));
    assert.equal(existsSync(path + '.pre-appblocks'), false);
    previous[index] = 0xff;
  }
  writeFileSync(path, previous);
  writeFileSync(path + '.pre-appblocks', 'keep');
  assert.throws(() => prepareFlash(layout, path), { code: 'EEXIST' });
  assert.ok(readFileSync(path).equals(previous));
  assert.equal(readFileSync(path + '.pre-appblocks', 'utf8'), 'keep');
});

test('migrate the old factory table once, with a private recovery copy and intact NVS', t => {
  const { path, layout } = fixture(t);
  const previous = image('factory');
  previous.fill(0x37, 0x9000, 0xf000);
  previous[0x10000] = 0x42;
  writeFileSync(path, previous);
  prepareFlash(layout, path);
  const expected = image();
  expected.fill(0x37, 0x9000, 0xf000);
  assert.ok(readFileSync(path).equals(expected));
  assert.equal(statSync(path + '.pre-apps').mode & 0o777, 0o600);
  prepareFlash(layout, path);
  assert.ok(readFileSync(path + '.pre-apps').equals(previous));
});

test('add private databases without changing saved notes, grants or package banks', t => {
  const { path, layout } = fixture(t);
  const previous = image('apps');
  previous.fill(0x44, 0x9000, 0xf000);
  previous.fill(0x11, 0x110000, 0x220000);
  previous[0x10000] = 0x42;
  writeFileSync(path, previous);
  prepareFlash(layout, path);
  const expected = image();
  expected.fill(0x44, 0x9000, 0xf000);
  expected.fill(0x11, 0x110000, 0x220000);
  assert.ok(readFileSync(path).equals(expected));
  assert.equal(statSync(path + '.pre-appdb').mode & 0o777, 0o600);
  prepareFlash(layout, path);
  assert.ok(readFileSync(path + '.pre-appdb').equals(previous));
  assert.equal(existsSync(path + '.pre-apps'), false);
});

test('refuse occupied database space and conflicting backups without touching the old flash', t => {
  const { path, layout } = fixture(t);
  const previous = image('apps');
  for (const index of [0x220000, 0x25ffff, 0x3fffff]) {
    previous[index] = 0;
    writeFileSync(path, previous);
    assert.throws(() => prepareFlash(layout, path), /Incompatible flash/);
    assert.ok(readFileSync(path).equals(previous));
    assert.equal(existsSync(path + '.pre-appdb'), false);
    previous[index] = 0xff;
  }
  writeFileSync(path, previous);
  writeFileSync(path + '.pre-appdb', 'keep');
  assert.throws(() => prepareFlash(layout, path), { code: 'EEXIST' });
  assert.ok(readFileSync(path).equals(previous));
  assert.equal(readFileSync(path + '.pre-appdb', 'utf8'), 'keep');
});

test('leave the original device and existing recovery copy untouched on backup collision', t => {
  const { path, layout } = fixture(t);
  const previous = image('factory');
  writeFileSync(path, previous);
  writeFileSync(path + '.pre-apps', 'keep');
  assert.throws(() => prepareFlash(layout, path), { code: 'EEXIST' });
  assert.ok(readFileSync(path).equals(previous));
  assert.equal(readFileSync(path + '.pre-apps', 'utf8'), 'keep');
});

test('refuse an unknown table, wrong flash size or legacy data outside the factory layout', t => {
  const { path, layout } = fixture(t);
  const changed = image('factory');
  changed[0x8004] ^= 1;
  const occupied = image('factory');
  occupied[0x110000] = 0;
  for (const data of [changed, occupied, image().subarray(0, -1), image('factory').subarray(0, -1)]) {
    writeFileSync(path, data);
    assert.throws(() => prepareFlash(layout, path), /Incompatible flash/);
    assert.ok(readFileSync(path).equals(data));
    assert.equal(existsSync(path + '.pre-apps'), false);
  }
  writeFileSync(path, layout.image);
  for (const old of ['appblocks', 'appdb', 'apps', 'factory'])
    assert.throws(() => prepareFlash({ image: image(old) }, path), /Incompatible flash/);
  assert.ok(readFileSync(path).equals(layout.image));
});

test('upgrade an appblocks device only into erased organizer space and preserve its backup', t => {
  const { path, layout } = fixture(t);
  const old = image('appblocks');
  old.fill(0x25, 0x9000, 0xf000);
  old.fill(0x65, 0x110000, 0x3e0000);
  for (const index of [0x3e0000, 0x3fffff]) {
    old[index] = 0;
    writeFileSync(path, old);
    assert.throws(() => prepareFlash(layout, path), /Incompatible flash/);
    assert.ok(readFileSync(path).equals(old));
    assert.equal(existsSync(path + '.pre-organizer'), false);
    old[index] = 0xff;
  }
  writeFileSync(path, old);
  prepareFlash(layout, path);
  const expected = image();
  old.copy(expected, 0x9000, 0x9000, 0xf000);
  old.copy(expected, 0x110000, 0x110000, 0x3e0000);
  assert.ok(readFileSync(path).equals(expected));
  assert.equal(statSync(path + '.pre-organizer').mode & 0o777, 0o600);
  prepareFlash(layout, path);
  assert.ok(readFileSync(path + '.pre-organizer').equals(old));
  writeFileSync(path, old);
  assert.throws(() => prepareFlash(layout, path), { code: 'EEXIST' });
  assert.ok(readFileSync(path).equals(old));
});

test('protected provisioning needs blank user partitions and never changes an existing profile in place', t => {
  const { path, layout } = fixture(t);
  for (const offset of [0x9000, 0x110000, 0x260000, 0x3e0000]) {
    const dirty = image();
    dirty[offset] = 0;
    assert.throws(() => prepareFlash({ image: dirty }, path, true), /erased/);
    assert.equal(existsSync(path), false);
  }
  prepareFlash(layout, path, true);
  const bytes = readFileSync(path);
  assert.equal(bytes.subarray(0x220000, 0x22000e).toString(), 'TASC-SECURE-1\n');
  assert.throws(() => prepareFlash(layout, path), /protection mismatch/);
  prepareFlash(layout, path, true);
  assert.ok(bytes.equals(readFileSync(path)));
  writeFileSync(path, layout.image);
  assert.throws(() => prepareFlash(layout, path, true), /protection mismatch/);
  assert.ok(layout.image.equals(readFileSync(path)));
});
