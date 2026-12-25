// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parsePackage } from '../firmware/apps/package.ts';
import { adapters, board, featureMask } from '../firmware/drivers/device.ts';
import { openVolume } from '../simulator/core/protected.ts';
import { createCode, parseKey } from '../simulator/secure.ts';
import { openWidgets } from '../simulator/core/widgets.ts';
import { storageBindings } from './storage.ts';

const feature = featureMask(['storage.protected']);
const legacy = featureMask(adapters.core);
const marker = Uint8Array.from({ length: 123 }, (_, i) => (83 + 17 * i) & 255);
const samples = ['secure-note.tasc', 'secure-note-go.tasc'].map(name => {
  const bytes = readFileSync(new URL('../examples/secure-note/dist/' + name, import.meta.url));
  return { ...parsePackage(bytes), bytes: Uint8Array.from(bytes).buffer };
});

test('protected storage is a host capability, never enabled just by the board', () => {
  assert.equal(feature, 1 << 19);
  assert.equal(featureMask(board.supported) & feature, feature);
  for (const adapter of Object.values(adapters)) assert.equal(featureMask(adapter) & feature, 0);
  for (const app of samples) {
    assert.equal(app.required, featureMask(['display', 'storage', 'storage.protected']));
    assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(app.wasm)),
      [{ module: 'tasc', name: 'feature', kind: 'function' }]);
    assert.ok(!Buffer.from(app.bytes).includes(marker), 'fixture must generate its test bytes at runtime');
  }
});

test('secret bindings require protection and write permission, plain guests retain their ABI', () => {
  const plain = { requires: ['display', 'storage'], optional: [], permissions: ['data.read', 'data.write'] };
  const optional = { ...plain, optional: ['storage.protected'] };
  const secure = { ...plain, requires: [...plain.requires, 'storage.protected'] };
  for (const language of ['rust', 'go'] as const) {
    assert.equal(storageBindings(plain, language), '');
    assert.match(storageBindings(optional, language), /storage_status|StorageStatus/);
    assert.doesNotMatch(storageBindings(optional, language), /tasc_data/);
    for (const manifest of [plain, optional, { ...secure, permissions: ['data.read'] }])
      assert.throws(() => storageBindings(manifest, language, { slots: 4 }), /storage.protected and data.write/);
    for (const config of [false, null, {}, { slots: 3 }, { slots: 4, extra: true }])
      assert.throws(() => storageBindings(secure, language, config), /four slots/);
    assert.match(storageBindings(secure, language, { slots: 4 }), /tasc_data/);
  }
});

for (const [first, second] of [samples, [...samples].reverse()]) {
  test('protected slot from revision ' + first.manifest.revision + ' reopens in revision ' + second.manifest.revision, async () => {
    const rows = new Map<string, string>();
    const disk = {
      getItem: (key: string) => rows.get(key) ?? null,
      setItem: (key: string, value: string) => { rows.set(key, value); },
      removeItem: (key: string) => { rows.delete(key); },
    };
    const key = await parseKey(createCode());
    const unlock = () => openVolume(disk, 'device-a', key, () => {});
    let volume = await unlock();
    let enabled = legacy;
    const open = (app: typeof first) => openWidgets(app.bytes, app.digest, () => enabled, volume.store);
    await assert.rejects(open(first), /Required service unavailable/);
    enabled |= feature;
    const a = await open(first);
    assert.deepEqual(a.view(), { caption: 'Protected', value: 'Empty' });
    assert.equal(a.press('S').value, 'Staged');
    const before = volume.store.getItem('tasc.app.secure-note.data.v1')!;
    const window = Buffer.from(before, 'base64');
    assert.equal(window.length, 512);
    assert.ok(window.subarray(0, 384).every(byte => !byte));
    assert.deepEqual(window.subarray(389), Buffer.from(marker));
    enabled = legacy;
    assert.throws(() => a.press('C'), /Required service unavailable/);
    await assert.rejects(open(second), /Required service unavailable/);
    assert.equal(volume.store.getItem('tasc.app.secure-note.data.v1'), before);
    enabled |= feature;
    await volume.flush();
    volume.close();
    assert.ok(!rows.has('tasc.app.secure-note.data.v1'));
    volume = await unlock();
    const b = await open(second);
    assert.equal(b.view().value, 'Present');
    assert.equal(b.press('R').value, 'Present');
    assert.equal(b.press('C').value, 'Empty');
    assert.ok(Buffer.from(volume.store.getItem('tasc.app.secure-note.data.v1')!, 'base64').every(byte => !byte));
    assert.equal((await open(first)).view().value, 'Empty');
    await volume.flush();
    volume.close();
  });

  test('revision ' + first.manifest.revision + ' refuses access if the host reports no protection', async () => {
    const { instance } = await WebAssembly.instantiate(first.wasm, { tasc: { feature: () => 0 } });
    const guest = instance.exports as unknown as {
      _initialize?: () => void; tasc_data(): number; memory: WebAssembly.Memory;
      tasc_event(kind: number, key: number, state: number): number;
    };
    guest._initialize?.();
    const data = new Uint8Array(guest.memory.buffer, guest.tasc_data(), 512);
    for (const key of 'SRC') assert.equal(guest.tasc_event(7, key.charCodeAt(0), 0), 3);
    assert.ok(data.every(byte => !byte));
  });
}
