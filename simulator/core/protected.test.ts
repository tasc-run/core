// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { appIds, createMedium, encodeMedium, to64 } from '../media.ts';
import { devices, deviceDomain } from '../devices.ts';
import { capabilities } from '../profile.ts';
import { createCode, parseKey } from '../secure.ts';
import { startCore, type CoreKind } from '../wasm/driver.ts';
import { mediaKey, mount, replaceMedium, type Store } from './cartridge.ts';
import { openClock } from './clock.ts';
import { organizer } from './organizer.ts';
import { deviceSlots, encryptedCopy, isProtectedDevice, openGuest, openVolume, protectedName, readCartridge } from './protected.ts';
import { contactsReleases, openWidgets, secureNoteReleases } from './widgets.ts';

const read = (file: string) => Uint8Array.from(readFileSync(new URL(file, import.meta.url))).buffer;
const apps = appIds.map(id => read('../../examples/' + id + '/dist/' + id + '.tasc'));
const sources = { apps, service: read('../wasm/organizer.wasm') };
const options = { apps: true, note: true, contacts: true, organizer: true, readOnly: false };
const quiet = () => {};

function browser() {
  const values = new Map<string, string>();
  const storage: Store = {
    getItem: key => values.get(key) ?? null,
    setItem(key, value) { values.set(key, value); },
    removeItem(key) { values.delete(key); },
  };
  return { values, storage };
}

async function start(kind: CoreKind, storage: Pick<Store, 'getItem' | 'setItem'>) {
  const core = await startCore(kind, storage, read('../wasm/' + kind + '.wasm'));
  const check = (s: boolean, protectedStorage: boolean) =>
    capabilities(s, core, undefined, undefined, 0, protectedStorage).enabled.includes('storage.protected');
  assert.equal(check(true, true), true);
  assert.equal(check(true, false), false);
  assert.equal(check(false, true), false);
  return core;
}

for (const primary of ['rust', 'tinygo'] as const) {
  const secondary = primary === 'rust' ? 'tinygo' : 'rust';
  test(primary + ' protected local records and agenda survive a Core change without touching legacy data', async () => {
    const { values, storage } = browser();
    const legacy = 'tasc.core.note.v1';
    storage.setItem(legacy, 'Unchanged legacy note');
    const key = await parseKey(createCode());
    const session = await openVolume(storage, 'device-a', key, quiet);
    const core = await start(primary, session.store);
    core.command('notes');
    assert.equal(core.state.note, '');
    core.save('Private note');
    const agenda = await organizer(core, session.store, openClock(core, session.store, () => null), () => true, sources);
    agenda.tick('2028-02-29 12:00', 0);
    agenda.enter('tasks');
    for (const action of ['open', 'org-left', 'cal-type', 'open', 'org-left']) agenda.action(action, 'Private reminder');
    assert.equal(agenda.count, 1);
    await session.flush();
    session.close();
    assert.throws(() => session.store.getItem(legacy), /locked/);
    assert.deepEqual([...values.keys()], [legacy, protectedName('device-a')]);
    assert.equal(storage.getItem(legacy), 'Unchanged legacy note');
    const disk = storage.getItem(protectedName('device-a'))!;
    assert.ok(atob(disk).startsWith('TASCSEC/1'));
    assert.doesNotMatch(atob(disk), /Private note|Private reminder|tasc.core/);
    await assert.rejects(openVolume(storage, 'device-a', await parseKey(createCode()), quiet));
    storage.setItem(protectedName('device-b'), disk);
    await assert.rejects(openVolume(storage, 'device-b', key, quiet));
    const reopened = await openVolume(storage, 'device-a', key, quiet);
    const other = await start(secondary, reopened.store);
    assert.equal(other.state.note, 'Private note');
    const restored = await organizer(other, reopened.store, openClock(other, reopened.store, () => null), () => true, sources);
    assert.equal(restored.count, 1);
  });

  test(primary + ' protected cartridge preserves files, notes and SQLite across A → B → A', async () => {
    const { values, storage } = browser();
    const code = createCode();
    const volume = await openVolume(storage, 'cartridge', await parseKey(code), quiet);
    const snapshot = replaceMedium(volume.store, null, await createMedium(apps));
    const first = mount(volume.store, snapshot, options);
    const core = await start(primary, first.notes(browser().storage));
    core.command('notes');
    core.save('Private note');
    first.saveFiles([{ name: 'Private.map', kind: 'map', data: to64(Uint8Array.of(1,2,3)) }]);
    const a = await openWidgets(read('../../examples/contacts/dist/contacts.tasc'), contactsReleases.rust.pin,
      () => 9, await first.contactsDatabase());
    a.press('N'); a.paste('Private name'); a.press('K'); a.paste('00000000017'); a.press('K');
    await volume.flush();
    const expected = first.medium;
    first.eject();
    volume.close();
    assert.deepEqual([...values.keys()], [protectedName('cartridge')]);
    const encrypted = encryptedCopy(storage);
    assert.doesNotMatch(Buffer.from(encrypted).toString('latin1'), /Private|SQLite format 3|TASCART|00000000017/);
    assert.deepEqual(await readCartridge(encrypted, await parseKey(code)), expected);
    await assert.rejects(readCartridge(await encodeMedium(expected), await parseKey(code)));
    await assert.rejects(readCartridge(encrypted, await parseKey(createCode())));
    const next = await openVolume(storage, 'cartridge', await parseKey(code), quiet);
    const second = mount(next.store, next.store.getItem(mediaKey)!, options);
    const b = await start(secondary, second.notes(browser().storage));
    assert.equal(b.state.note, 'Private note');
    const guest = await openWidgets(read('../../examples/contacts/dist/contacts-go.tasc'), contactsReleases.go.pin,
      () => 9, await second.contactsDatabase());
    assert.equal(guest.view().value, '00000000017');
    guest.press('E'); guest.paste(' B'); guest.press('K'); guest.press('K');
    await next.flush();
    second.eject();
    next.close();
    const before = encryptedCopy(storage);
    const last = await openVolume(storage, 'cartridge', await parseKey(code), quiet);
    const back = mount(last.store, last.store.getItem(mediaKey)!, { ...options, readOnly: true });
    const check = await openWidgets(read('../../examples/contacts/dist/contacts.tasc'), contactsReleases.rust.pin,
      () => 9, await back.contactsDatabase());
    assert.equal(check.view().caption, '#01 Private name B');
    assert.throws(() => check.press('N'), /Read-only/);
    assert.deepEqual(encryptedCopy(storage), before);
  });
}

test('failed encrypted writes lock the session and preserve the last confirmed snapshot', async () => {
  const { storage } = browser();
  const key = await parseKey(createCode());
  const reports: string[] = [];
  const session = await openVolume(storage, 'device-a', key, state => reports.push(state));
  session.store.setItem('test', 'first');
  await Promise.resolve();
  session.store.setItem('test', 'confirmed');
  await session.flush();
  assert.deepEqual(reports, ['saving', 'saved']);
  storage.setItem = () => { throw Error('Quota exhausted'); };
  session.store.setItem('test', 'unconfirmed');
  await assert.rejects(session.flush(), /locked/);
  assert.throws(() => session.store.getItem('test'), /locked/);
  assert.equal(reports.at(-1), 'failed');
  const reopened = await openVolume(storage, 'device-a', key, quiet);
  assert.equal(reopened.store.getItem('test'), 'confirmed');
});

test('a concurrent change cannot be overwritten by an older pending encrypted write', async () => {
  const { storage } = browser();
  const key = await parseKey(createCode());
  const volume = await openVolume(storage, 'device-b', key, quiet);
  await volume.flush();
  volume.store.setItem('test', 'changed');
  storage.setItem(protectedName('device-b'), 'replacement');
  await assert.rejects(volume.flush(), /locked/);
  assert.equal(storage.getItem(protectedName('device-b')), 'replacement');
});

test('Secure Note requires a protected live device and both releases share the encrypted sample', async () => {
  const { storage } = browser();
  const key = await parseKey(createCode());
  const mask = () => 0x80009;
  const rust = read('../../examples/secure-note/dist/secure-note.tasc');
  const go = read('../../examples/secure-note/dist/secure-note-go.tasc');
  const first = await openVolume(storage, 'device-a', key, quiet);
  const pin = secureNoteReleases.rust.pin;
  await assert.rejects(openWidgets(rust, pin, mask, storage), /unavailable/);
  await assert.rejects(openWidgets(rust, pin, mask), /unavailable/);
  await assert.rejects(openWidgets(rust, pin, () => 9, first.store), /unavailable/);
  const app = await openWidgets(rust, pin, mask, first.store);
  assert.deepEqual(app.view(), { caption: 'Protected', value: 'Empty' });
  assert.equal(app.press('S').value, 'Staged');
  assert.equal(app.press('R').value, 'Present');
  await first.flush();
  first.close();
  assert.throws(() => app.press('R'), /unavailable/);
  assert.equal(storage.getItem('tasc.app.secure-note.data.v1'), null);
  const second = await openVolume(storage, 'device-a', key, quiet);
  const other = await openWidgets(go, secureNoteReleases.go.pin, mask, second.store);
  assert.equal(other.view().value, 'Present');
  assert.equal(other.press('C').value, 'Empty');
  await second.flush();
  second.close();
  const back = await openVolume(storage, 'device-a', key, quiet);
  assert.equal((await openWidgets(rust, pin, mask, back.store)).view().value, 'Empty');
});

test('guest requires authenticated media and cannot create or replace a cartridge with another key', async () => {
  const { storage, values } = browser();
  const key = await parseKey(createCode());
  const otherKey = await parseKey(createCode());
  await assert.rejects(openGuest(storage, key, quiet), /No cartridge/);
  const original = await createMedium(apps);
  await assert.rejects(openGuest(storage, key, quiet, await encodeMedium(original)));
  assert.equal(values.size, 0);
  const source = browser().storage;
  async function image(key: CryptoKey) {
    const volume = await openVolume(source, 'cartridge', key, quiet);
    replaceMedium(volume.store, null, original);
    await volume.flush();
    volume.close();
    const bytes = encryptedCopy(source);
    source.removeItem(protectedName('cartridge'));
    return bytes;
  }
  const bytes = await image(key);
  const guest = await openGuest(storage, key, quiet, bytes);
  assert.deepEqual([...values.keys()], [protectedName('cartridge')]);
  const card = mount(guest.card.store, guest.card.store.getItem(mediaKey)!, options);
  card.saveFiles([{ name: 'Updated.map', kind: 'map', data: to64(Uint8Array.of(7)) }]);
  await guest.card.flush();
  card.eject();
  guest.card.close();
  guest.volume.close();
  const latest = encryptedCopy(storage);
  await assert.rejects(openGuest(storage, key, quiet, bytes, () => true), /Older/);
  await assert.rejects(openGuest(storage, otherKey, quiet, await image(otherKey), () => true));
  assert.deepEqual(encryptedCopy(storage), latest);
});

test('guest uses only RAM and the cartridge across both cores without reading either private profile', async () => {
  const { storage, values } = browser();
  const key = await parseKey(createCode());
  const source = await openVolume(storage, 'cartridge', key, quiet);
  replaceMedium(source.store, null, await createMedium(apps));
  await source.flush();
  source.close();
  for (const domain of ['device-a', 'device-b'] as const) {
    const device = await openVolume(storage, domain, await parseKey(createCode()), quiet);
    device.store.setItem('test', domain);
    await device.flush();
    device.close();
  }
  const before = [...values];
  const check = (id: string) => assert.equal(id, protectedName('cartridge'));
  const strict: Store = {
    getItem(id) { check(id); return storage.getItem(id); },
    setItem(id, value) { check(id); storage.setItem(id, value); },
    removeItem() { throw Error('unexpected removal'); },
  };
  const guest = await openGuest(strict, key, quiet);
  assert.equal(isProtectedDevice(guest.volume.store), false);
  assert.equal(guest.volume.store.getItem('test'), null);
  guest.volume.store.setItem('test', 'temporary');
  const card = mount(guest.card.store, guest.card.store.getItem(mediaKey)!, options);
  const rust = await start('rust', card.notes(guest.volume.store));
  rust.command('notes');
  rust.save('Guest change');
  const tiny = await start('tinygo', card.notes(guest.volume.store));
  assert.equal(tiny.state.note, 'Guest change');
  await guest.card.flush();
  card.eject();
  guest.card.close();
  guest.volume.close();
  assert.throws(() => guest.volume.store.getItem('test'), /ended/);
  const next = await openGuest(strict, key, quiet);
  assert.equal(next.volume.store.getItem('test'), null);
  assert.equal(JSON.parse(next.card.store.getItem(mediaKey)!).note, 'Guest change');
  assert.deepEqual([...values].slice(1), before.slice(1));
});

test('protected picker uses only storage keys, keeps old A/B names and offers the first free slot up to Z', () => {
  const keys = ['tasc.secure.v1.device-b', 'tasc.virtual.cartridge.v1', 'tasc.secure.v1.device-a', 'tasc.secure.v1.device-zz'];
  const index = { get length() { return keys.length; }, key(i: number) { return keys[i] ?? null; } };
  assert.deepEqual(deviceSlots(index).saved, ['A', 'B']);
  assert.equal(deviceSlots(index).unused[0], 'C');
  for (const id of devices.slice(2)) keys.push(protectedName(deviceDomain(id)));
  assert.deepEqual(deviceSlots(index), { saved: devices, unused: [] });
  keys.splice(keys.indexOf('tasc.secure.v1.device-x'), 1);
  assert.deepEqual(deviceSlots(index).unused, ['X']);
});

test('A → B → C → A carries only the edited guest note across three independent private profiles', async () => {
  const { storage, values } = browser();
  const keys = new Map<string, CryptoKey>();
  for (const id of ['A', 'B', 'C'] as const) {
    const key = await parseKey(createCode());
    keys.set(id, key);
    const device = await openVolume(storage, deviceDomain(id), key, quiet);
    const core = await start('rust', device.store);
    core.command('notes');
    core.save('Local ' + id);
    await device.flush();
    device.close();
  }
  await assert.rejects(openVolume(storage, 'device-c', keys.get('A')!, quiet));
  const privateProfiles = [...values];
  const key = await parseKey(createCode());
  const source = await openVolume(storage, 'cartridge', key, quiet);
  replaceMedium(source.store, null, await createMedium(apps));
  await source.flush();
  source.close();
  let note = '';
  for (const id of ['A', 'B', 'C', 'A'] as const) {
    const guest = await openGuest(storage, key, quiet);
    const card = mount(guest.card.store, guest.card.store.getItem(mediaKey)!, options);
    const core = await start(id === 'B' ? 'tinygo' : 'rust', card.notes(guest.volume.store));
    assert.equal(core.state.note, note);
    core.command('notes');
    note += id;
    core.save(note);
    await guest.card.flush();
    card.eject();
    guest.card.close();
    guest.volume.close();
  }
  assert.deepEqual([...values].slice(0, 3), privateProfiles);
  for (const id of ['A', 'B', 'C'] as const) {
    const device = await openVolume(storage, deviceDomain(id), keys.get(id)!, quiet);
    assert.equal((await start('tinygo', device.store)).state.note, 'Local ' + id);
    device.close();
  }
});
