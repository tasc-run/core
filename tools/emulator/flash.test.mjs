// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { prepareFlash, selectCore } from './flash.mjs';

test('only explicit core names can be used as build paths', () => {
  assert.equal(selectCore('rust'), 'rust');
  assert.equal(selectCore('tinygo'), 'tinygo');
  for (const invalid of ['', 'cpp', '../rust', 'tinygo/../rust', 'Rust', null]) {
    assert.throws(() => selectCore(invalid), /Expected Core/);
  }
});

// The two ESP-IDF tables, including their checksum records. These fixtures
// contain no firmware or user data and need no SDK to run.
function image(legacy = false) {
  const flash = Buffer.alloc(0x400000, 0xff);
  const common = [
    'aa50010200900000006000006e76730000000000000000000000000000000000',
    'aa50010100f00000001000007068795f696e6974000000000000000000000000',
    'aa5000000000010000001000666163746f727900000000000000000000000000',
  ];
  if (!legacy) common.push('aa50014000001100000011006170707300000000000000000000000000000000');
  common.push('ebebffffffffffffffffffffffffffff',
    legacy ? 'f4ad4f4538564b5d7435b62c75b69524' : 'eff8a121ec3fea19ac809ea6aaf3ca9e');
  Buffer.from(common.join(''), 'hex').copy(flash, 0x8000);
  return flash;
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tasc-flash-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'device.bin');
  return { path, layout: { image: image() } };
}

test('preserve both ends of NVS and all sixteen package banks across Core changes', t => {
  const { path, layout } = fixture(t);
  prepareFlash(layout, path);
  const previous = readFileSync(path);
  assert.ok(previous.equals(layout.image));
  previous.fill(0x42, 0x9000, 0xf000);
  previous.fill(0x55, 0x110000, 0x220000);
  writeFileSync(path, previous);
  const inode = statSync(path).ino;
  prepareFlash(layout, path);
  assert.equal(statSync(path).ino, inode);
  const next = image();
  for (const index of [0, 0x8fff, 0xf000, 0x10ffff, 0x220000]) {
    next[index] = previous[index] = 0x21;
  }
  prepareFlash({ image: next }, path);
  assert.ok(readFileSync(path).equals(previous));
  assert.equal(next[0x9000], 0xff);
  assert.equal(next[0x110000], 0xff);
  assert.equal(existsSync(path + '.pre-apps'), false);
});

test('migrate the old factory table once, with a private recovery copy and intact NVS', t => {
  const { path, layout } = fixture(t);
  const previous = image(true);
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

test('leave the original device and existing recovery copy untouched on backup collision', t => {
  const { path, layout } = fixture(t);
  const previous = image(true);
  writeFileSync(path, previous);
  writeFileSync(path + '.pre-apps', 'keep');
  assert.throws(() => prepareFlash(layout, path), { code: 'EEXIST' });
  assert.ok(readFileSync(path).equals(previous));
  assert.equal(readFileSync(path + '.pre-apps', 'utf8'), 'keep');
});

test('refuse an unknown table, wrong flash size or legacy data outside the factory layout', t => {
  const { path, layout } = fixture(t);
  const changed = image(true);
  changed[0x8004] ^= 1;
  const occupied = image(true);
  occupied[0x110000] = 0;
  for (const data of [changed, occupied, image().subarray(0, -1), image(true).subarray(0, -1)]) {
    writeFileSync(path, data);
    assert.throws(() => prepareFlash(layout, path), /Incompatible flash/);
    assert.ok(readFileSync(path).equals(data));
    assert.equal(existsSync(path + '.pre-apps'), false);
  }
  writeFileSync(path, layout.image);
  assert.throws(() => prepareFlash({ image: image(true) }, path), /Incompatible flash/);
  assert.ok(readFileSync(path).equals(layout.image));
});
