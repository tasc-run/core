// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { apps, releases, sourceHashes, verifyTimers } from '../experiments/timer-wasm/verify.ts';
import { createPackage, parsePackage } from '../firmware/apps/package.ts';

const packages = releases.map(name => readFileSync(new URL(name + '.tasc', apps)));

test('Timer tracks the SDK, compiler recipe, manifests and canonical event packages', () => {
  const checked = JSON.parse(readFileSync(new URL('../experiments/timer-wasm/sha256.json', import.meta.url), 'utf8'));
  assert.deepEqual(sourceHashes(), checked.sources);
  for (const [i, name] of releases.entries()) {
    const bytes = packages[i];
    const { manifest, digest, wasm, required, optional } = parsePackage(bytes);
    assert.equal(digest, checked.packages[name]);
    assert.deepEqual(manifest, JSON.parse(readFileSync(new URL(name + '.json', apps), 'utf8')));
    assert.equal(manifest.id, 'timer');
    assert.equal(manifest.revision, i + 1);
    assert.equal(manifest.abi, 'tasc.events.v1');
    assert.deepEqual(manifest.permissions, ['data.read', 'data.write']);
    assert.equal(required, 0x29);
    assert.equal(optional, 0x06);
    assert.deepEqual([...bytes.subarray(4, 7)], [1, 2, 3]);
    assert.deepEqual(createPackage(manifest, wasm), bytes);
    const readOnly = createPackage({ ...manifest, permissions: ['data.read'] }, wasm);
    assert.equal(readOnly[6], 1);
    assert.deepEqual(parsePackage(readOnly).manifest.permissions, ['data.read']);
  }
});

test('both Timer guests implement the same transitions and restore each other’s state', () => {
  verifyTimers(packages);
});

test('event guests cannot be packaged with Notes imports, permissions or a legacy header', () => {
  const { manifest, wasm } = parsePackage(packages[0]);
  const notes = readFileSync(new URL('rust.wasm', apps));
  for (const permissions of [['notes.read'], ['data.read', 'notes.write'], ['data.write'], ['data.read', 'data.read']]) {
    assert.throws(() => createPackage({ ...manifest, permissions }, wasm), /data.read/);
  }
  assert.throws(() => createPackage({ ...manifest, format: 'tasc.app.v0' }, wasm));
  assert.throws(() => createPackage(manifest, notes), /Unexpected WebAssembly import/);
  assert.throws(() => createPackage({ ...manifest, abi: 'tasc.notes.v0', permissions: ['notes.read'] }, wasm),
    /Missing Notes import/);
  for (const [offset, byte] of [[4, 0], [5, 1], [5, 3], [6, 2]]) {
    const changed = Buffer.from(packages[0]);
    changed[offset] = byte;
    createHash('sha256').update(changed.subarray(0, -32)).digest().copy(changed, changed.length - 32);
    assert.throws(() => parsePackage(changed));
  }
  for (const name of ['tasc_event', 'tasc_view']) {
    const changed = Buffer.from(wasm);
    changed[changed.indexOf(name)] = 0x78;
    assert.ok(WebAssembly.validate(changed));
    assert.throws(() => createPackage(manifest, changed), /Unexpected WebAssembly export/);
  }
});
