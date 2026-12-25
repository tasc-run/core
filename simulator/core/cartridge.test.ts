// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createMedium, decodeMedium, encodeMedium, to64, type MountOptions } from '../media.ts';
import { startCore, type CoreKind } from '../wasm/driver.ts';
import { deviceStore, downloadName, mediaKey, mount, replaceMedium, type Cartridge, type Device, type Store } from './cartridge.ts';
import { openClock } from './clock.ts';
import { organizer } from './organizer.ts';

const read = (file: string) => Uint8Array.from(readFileSync(new URL(file, import.meta.url))).buffer;
const apps = ['calendar', 'clock', 'tasks'].map(id => read('../../examples/' + id + '/dist/' + id + '.tasc'));
const sources = { apps, service: read('../wasm/organizer.wasm') };
const full = { apps: true, organizer: true, note: true, readOnly: false };
const agendaKey = 'tasc.core.organizer.v1';
const noteKey = 'tasc.core.note.v1';

test('imported file labels cannot choose an executable download extension', () => {
  assert.equal(downloadName({ name: 'route.map', kind: 'map', data: '' }), 'route.map');
  assert.equal(downloadName({ name: 'photo.jpg.exe', kind: 'photo', data: '' }), 'photo.jpg.exe.bin');
  assert.equal(downloadName({ name: 'notes.html', kind: 'database', data: '' }), 'notes.html.bin');
});

async function lab() {
  const values = new Map<string, string>();
  const storage: Store = {
    getItem: key => values.get(key) ?? null,
    setItem(key, value) { values.set(key, value); },
    removeItem(key) { values.delete(key); },
  };
  replaceMedium(storage, null, await createMedium(apps));
  const insert = (options: MountOptions = full) => mount(storage, values.get(mediaKey)!, options);
  async function boot(device: Device, kind: CoreKind, cartridge?: Cartridge) {
    const local = deviceStore(storage, device);
    const core = await startCore(kind, cartridge?.notes(local) ?? local, read('../wasm/' + kind + '.wasm'));
    const clock = openClock(core, local, () => null);
    const app = await organizer(core, local, clock, () => true, sources, cartridge);
    app.tick('2028-02-29 12:00', 0);
    return { core, app, local };
  }
  return { boot, storage, insert };
}

for (const primary of ['rust', 'tinygo'] as const) {
  const secondary = primary === 'rust' ? 'tinygo' : 'rust';
  test(primary + ' A → B → A keeps device installs, grants and notes separate from mounted packages and data', async () => {
    const { boot, storage, insert } = await lab();
    for (const id of ['A', 'B'] as const) {
      const { core, app, local } = await boot(id, primary);
      core.command('notes');
      core.save('Device ' + id);
      local.setItem('tasc.app.calculator.data.v1', id);
      assert.ok(app.toggle('tasks'));
    }
    const original = storage.getItem(agendaKey);
    const first = insert();
    const a = await boot('A', primary, first);
    a.core.command('notes');
    assert.equal(a.core.state.note, '');
    a.core.save('Caffè');
    a.app.enter('tasks');
    assert.equal(a.app.installed('tasks'), false);
    assert.equal(a.app.page, 4, 'first launch requests permission');
    for (const key of ['open', 'org-left', 'cal-type', 'open', 'org-left']) a.app.action(key, 'Comprare il tè');
    assert.equal(a.app.count, 1);
    const switched = await boot('A', secondary, first);
    switched.app.enter('tasks');
    assert.equal(switched.app.page, 1, 'same insertion, same owner');
    assert.match(switched.app.view().labels.join(' '), /Comprare il tè/);
    first.saveFiles([{ name: 'area.map', kind: 'map', data: to64(Uint8Array.of(1,2,3)) }]);
    assert.deepEqual(await decodeMedium(await encodeMedium(first.medium)), first.medium);
    first.eject();
    const restored = await boot('A', primary);
    assert.equal(restored.core.state.note, 'Device A');
    assert.equal(restored.app.count, 0);
    assert.equal(storage.getItem(agendaKey), original);
    assert.equal(storage.getItem(noteKey), 'Device A');
    restored.app.enter('tasks');
    assert.equal(restored.app.page, 5, 'no local install');
    assert.throws(() => a.core.save('stale'), /unconfirmed/);
    const second = insert();
    const b = await boot('B', secondary, second);
    assert.equal(b.local.getItem('tasc.app.calculator.data.v1'), 'B');
    assert.equal(b.core.state.note, 'Caffè');
    b.core.command('notes');
    b.core.save('Modificata su B');
    assert.equal(second.medium.files[0].name, 'area.map');
    b.app.enter('tasks');
    assert.equal(b.app.page, 4);
    assert.doesNotMatch(b.app.view().labels.join(' '), /Comprare il tè/);
    b.app.action('open');
    b.app.action('org-right');
    assert.match(b.app.view().labels.join(' '), /\[x\]Comprare il tè/);
    assert.ok(b.app.toggle('tasks'), 'install a local copy');
    second.eject();
    const localB = await boot('B', secondary);
    assert.equal(localB.app.installed('tasks'), true);
    assert.equal(localB.core.state.note, 'Device B');
    localB.app.enter('tasks');
    assert.equal(localB.app.page, 4, 'the portable grant stays out of device storage');
    assert.equal(localB.app.count, 0);
    const back = await boot('A', primary, insert());
    assert.equal(back.core.state.note, 'Modificata su B');
    back.app.enter('tasks');
    back.app.action('open');
    assert.match(back.app.view().labels.join(' '), /\[x\]Comprare il tè/);
    assert.equal(back.local.getItem('tasc.app.calculator.data.v1'), 'A');
  });

  test(primary + ' local executable with portable agenda, independent note and read-only rejection', async () => {
    const { boot, insert, storage } = await lab();
    const card = insert({ ...full, apps: false, note: false });
    const first = await boot('A', primary, card);
    first.core.command('notes');
    first.core.save('Local');
    first.app.enter('calendar');
    for (const key of ['open', 'org-left', 'cal-type', 'open', 'open', 'open', 'open', 'open'])
      first.app.action(key, 'Viaggio');
    assert.equal(first.app.count, 1);
    assert.equal(card.medium.note, '');
    assert.equal(storage.getItem(noteKey), 'Local');
    card.eject();
    const snapshot = storage.getItem(mediaKey);
    const locked = insert({ ...full, readOnly: true });
    const other = await boot('B', secondary, locked);
    other.core.command('notes');
    assert.throws(() => other.core.save('rejected'), /unconfirmed/);
    other.app.enter('calendar');
    assert.match(other.app.view().labels.join(' '), /Read.only cartridge/i);
    assert.ok(!other.app.view().labels.includes('Allow'));
    other.app.action('open');
    assert.equal(locked.grants[0], 1);
    assert.match(other.app.view().labels.join(' '), /Viaggio/);
    other.app.enter('alarms');
    for (const key of ['open', 'org-left', 'cal-type', 'open', 'open', 'open', 'open', 'open'])
      other.app.action(key, 'Alarm');
    assert.equal(other.app.count, 1);
    other.app.enter('tasks');
    for (const key of ['open', 'org-left', 'cal-type', 'open', 'org-left'])
      other.app.action(key, 'Blocked');
    assert.match(other.app.view().labels.join(' '), /Read.only cartridge/i);
    assert.throws(() => locked.saveFiles([]), /Read-only/);
    assert.equal(storage.getItem(mediaKey), snapshot);
  });
}

test('invalid, stale and failed writes retain the last committed cartridge', async () => {
  const { storage, insert } = await lab();
  const a = insert(), stale = insert();
  const port = a.notes(storage);
  assert.throws(() => port.setItem(noteKey, 'x'.repeat(513)), /Invalid portable note/);
  port.setItem(noteKey, 'ok');
  const snapshot = storage.getItem(mediaKey)!;
  assert.throws(() => stale.notes(storage).setItem(noteKey, 'no'), /unavailable/);
  const failed = mount({ ...storage, setItem() { throw Error('full'); } }, snapshot, full);
  assert.throws(() => failed.notes(storage).setItem(noteKey, 'no'), /full/);
  assert.equal(failed.medium.note, 'ok');
  assert.equal(storage.getItem(mediaKey), snapshot);
});
