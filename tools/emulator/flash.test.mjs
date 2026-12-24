// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { prepareFlash, selectCore } from './flash.mjs';

test('only explicit core names can be used as build paths', () => {
  assert.equal(selectCore('rust'), 'rust');
  assert.equal(selectCore('tinygo'), 'tinygo');
  for (const invalid of ['', 'cpp', '../rust', 'tinygo/../rust', 'Rust', null]) {
    assert.throws(() => selectCore(invalid), /Expected Core/);
  }
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tasc-flash-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'device.bin');
  const layout = {
    image: Buffer.from('aPT____1'), tableOffset: 1, table: Buffer.from('PT'), start: 3, end: 7,
  };
  prepareFlash(layout, path);
  return { path, layout };
}

test('reopen unchanged flash in place and preserve only NVS on firmware change', t => {
  const { path, layout } = fixture(t);
  const inode = statSync(path).ino;
  assert.deepEqual(readFileSync(path), layout.image);
  writeFileSync(path, 'aPTnote1');
  prepareFlash(layout, path);
  assert.equal(statSync(path).ino, inode);
  prepareFlash({ ...layout, image: Buffer.from('bPT____2') }, path);
  assert.equal(readFileSync(path, 'utf8'), 'bPTnote2');
  assert.equal(layout.image.toString(), 'aPT____1');
});

test('refuse incompatible or truncated flash without changing it', t => {
  const { path, layout } = fixture(t);
  for (const data of ['aZZnote1', 'aPT']) {
    writeFileSync(path, data);
    assert.throws(() => prepareFlash(layout, path), /Incompatible flash/);
    assert.equal(readFileSync(path, 'utf8'), data);
  }
});
