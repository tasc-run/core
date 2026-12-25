// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createMedium, decodeMedium, encodeMedium, from64, to64, type MountOptions } from '../media.ts';
import { startCore, type CoreKind } from '../wasm/driver.ts';
import { deviceStore, downloadName, mediaKey, mount, replaceMedium, type Cartridge, type Device, type Store } from './cartridge.ts';
import { openClock } from './clock.ts';
import { organizer } from './organizer.ts';
import { calculatorReleases, contactsReleases, openWidgets, type WidgetApp } from './widgets.ts';

const read = (file: string) => Uint8Array.from(readFileSync(new URL(file, import.meta.url))).buffer;
const apps = ['calendar', 'clock', 'tasks'].map(id => read('../../examples/' + id + '/dist/' + id + '.tasc'));
const sources = { apps, service: read('../wasm/organizer.wasm') };
const full = { apps: true, organizer: true, note: true, readOnly: false };
const agendaKey = 'tasc.core.organizer.v1';
const noteKey = 'tasc.core.note.v1';
const databaseOnly = { apps: false, note: false, organizer: false, database: true, readOnly: false };

function calculator(language: keyof typeof calculatorReleases, storage: Parameters<typeof openWidgets>[3]) {
  const { url, pin } = calculatorReleases[language];
  return openWidgets(read('../../examples/calculator/dist/' + url.slice(3)), pin, () => 9, storage);
}
function calculate(app: WidgetApp, expression: string) {
  for (const key of expression + '=') app.press(key);
  return app.view().value;
}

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
  test(primary + ' A → B → A shares SQLite history across Calculator releases and restores both local logs', async () => {
    const { boot, storage, insert } = await lab();
    async function open(id: Device, card?: Cartridge) {
      const { core, local } = await boot(id, id === 'A' ? primary : secondary, card);
      core.command('timer');
      assert.equal(core.state.page, 'Timer');
      return calculator(id === 'A' ? 'rust' : 'go', card?.options.database ? await card.calculatorDatabase() : local);
    }
    calculate(await open('A'), '1+1');
    calculate(await open('B'), '2+2');
    const first = insert(databaseOnly);
    const a = await open('A', first);
    assert.equal(a.history('older').caption, 'No history');
    assert.equal(first.medium.generation, 0);
    assert.equal(calculate(a, '6*7'), '42');
    assert.equal(first.medium.generation, 1);
    const image = from64(first.medium.databases!.calculator!);
    assert.equal(new TextDecoder().decode(image.subarray(0, 16)), 'SQLite format 3\0');
    assert.deepEqual(await decodeMedium(await encodeMedium(first.medium)), first.medium);
    first.eject();
    assert.throws(() => a.history('older'), /unavailable/);
    const second = insert(databaseOnly);
    const b = await open('B', second);
    assert.deepEqual(b.history('older'), { caption: '6 * 7', value: '42' });
    assert.equal(calculate(b, '8+9'), '17');
    assert.equal(second.medium.generation, 2);
    second.eject();
    const back = insert({ ...databaseOnly, readOnly: true });
    const before = storage.getItem(mediaKey);
    const a2 = await open('A', back);
    assert.equal(calculate(a2, '9*9'), '81');
    assert.deepEqual(a2.history('older'), { caption: '8 + 9', value: '17' });
    assert.equal(a2.history('older').value, '42');
    assert.throws(() => a2.history('erase-history'), /Read-only/);
    assert.equal(storage.getItem(mediaKey), before);
    back.eject();
    assert.equal((await open('A')).history('older').value, '2');
    assert.equal((await open('B')).history('older').value, '4');
  });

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

test('portable SQLite rejects wrong owners, stale sessions and lost writes without switching to local history', async () => {
  const { storage, insert } = await lab();
  const local = insert();
  await assert.rejects(local.calculatorDatabase(), /not selected/);
  local.eject();
  const card = insert(databaseOnly);
  const first = await calculator('rust', await card.calculatorDatabase());
  const stale = await calculator('go', await card.calculatorDatabase());
  const contacts = read('../../examples/contacts/dist/contacts.tasc');
  await assert.rejects(openWidgets(contacts, contactsReleases.rust.pin, () => 9, await card.calculatorDatabase()), /cannot access/);
  calculate(first, '1+8');
  assert.throws(() => stale.history('older'), /Reopen/);
  card.eject();
  const saved = storage.getItem(mediaKey)!;
  const failed = mount({ ...storage, setItem() { throw Error('full'); } }, saved, databaseOnly);
  const blocked = await calculator('go', await failed.calculatorDatabase());
  assert.throws(() => calculate(blocked, '3+7'), /full/);
  assert.equal(blocked.history('older').value, '9');
  assert.equal(storage.getItem(mediaKey), saved);
  assert.equal(storage.getItem('tasc.app.calculator.data.v1'), null);
  failed.eject();
  const clear = insert(databaseOnly);
  (await calculator('go', await clear.calculatorDatabase())).history('erase-history');
  assert.equal((await calculator('rust', await clear.calculatorDatabase())).history('older').caption, 'No history');
  assert.equal(clear.medium.generation, 2);
});

test('a damaged private database cannot open as an empty or local log', async () => {
  const { storage, insert } = await lab();
  calculate(await calculator('rust', storage), '1+1');
  const card = insert(databaseOnly);
  calculate(await calculator('go', await card.calculatorDatabase()), '2+2');
  const corrupted = structuredClone(card.medium);
  card.eject();
  const bytes = from64(corrupted.databases!.calculator!);
  bytes.fill(0, 100); // Preserve the SQLite header but remove every table.
  corrupted.databases!.calculator = to64(bytes);
  const snapshot = JSON.stringify(corrupted);
  storage.setItem(mediaKey, snapshot);
  const damaged = insert(databaseOnly);
  await assert.rejects(calculator('rust', await damaged.calculatorDatabase()), /SQLite/);
  assert.equal(storage.getItem(mediaKey), snapshot);
  damaged.eject();
  assert.equal((await calculator('go', storage)).history('older').value, '2');
});

const contactsOnly = { ...databaseOnly, database: false, contacts: true };

function contacts(language: keyof typeof contactsReleases, storage: Parameters<typeof openWidgets>[3]) {
  const { url, pin } = contactsReleases[language];
  return openWidgets(read('../../examples/contacts/dist/' + url.slice(3)), pin, () => 9, storage);
}

function addContact(app: WidgetApp, name: string, phone: string) {
  app.press('N');
  app.paste(name);
  app.press('K');
  app.paste(phone);
  return app.press('K');
}

function findContact(app: WidgetApp, name: string) {
  app.press('F');
  app.paste(name);
  return app.press('K');
}

for (const primary of ['rust', 'tinygo'] as const) {
  test(primary + ' A → B → A edits and deletes Contacts across four portable SQLite windows', async () => {
    const { boot, storage, insert } = await lab();
    const secondary = primary === 'rust' ? 'tinygo' : 'rust';
    async function open(id: Device, card?: Cartridge) {
      const { core, local } = await boot(id, id === 'A' ? primary : secondary, card);
      core.command('timer');
      assert.equal(core.state.page, 'Timer');
      return contacts(id === 'A' ? 'rust' : 'go', card?.options.contacts ? await card.contactsDatabase() : local);
    }
    addContact(await open('A'), 'Local A', '111');
    addContact(await open('B'), 'Local B', '222');
    const first = insert(contactsOnly);
    const a = await open('A', first);
    assert.equal(first.medium.generation, 0);
    for (let i = 1; i <= 64; i++) {
      const n = String(i).padStart(2, '0');
      assert.equal(addContact(a, 'Test' + n, '+100' + n).caption, '#' + n + ' Test' + n);
    }
    assert.equal(addContact(a, 'Overflow', '999').caption, 'Directory full');
    assert.equal(first.medium.generation, 64);
    assert.deepEqual(await decodeMedium(await encodeMedium(first.medium)), first.medium);
    first.eject();
    assert.throws(() => a.press('>'), /unavailable/);
    const second = insert(contactsOnly);
    const b = await open('B', second);
    assert.deepEqual(findContact(b, 'Test64'), { caption: '*64 Test64', value: '+10064' });
    b.press('E');
    b.paste('B');
    b.press('K');
    b.paste('9');
    assert.deepEqual(b.press('K'), { caption: '#64 Test64B', value: '+100649' });
    assert.equal(findContact(b, 'Test17').caption, '*17 Test17');
    b.press('D');
    assert.equal(b.press('K').caption, 'Removed');
    second.eject();
    const locked = insert({ ...contactsOnly, readOnly: true });
    const before = storage.getItem(mediaKey);
    const back = await open('A', locked);
    assert.equal(back.view().caption, '#01 Test01');
    for (const action of ['N', 'E', 'D']) assert.throws(() => back.press(action), /Read-only/);
    assert.equal(findContact(back, 'Test16').value, '+10016');
    back.press('X');
    assert.equal(back.press('>').caption, '#18 Test18');
    assert.equal(findContact(back, 'Test33').value, '+10033');
    back.press('X');
    assert.deepEqual(findContact(back, 'Test64B'), { caption: '*64 Test64B', value: '+100649' });
    assert.equal(storage.getItem(mediaKey), before);
    locked.eject();
    assert.equal((await open('A')).view().caption, '#01 Local A');
    assert.equal((await open('B')).view().caption, '#01 Local B');
  });
}

test('Contacts and Calculator share a cartridge with independent owners and stale handles', async () => {
  const { insert } = await lab();
  const local = insert(databaseOnly);
  await assert.rejects(local.contactsDatabase(), /not selected/);
  local.eject();
  const card = insert({ ...databaseOnly, contacts: true });
  const directory = await card.contactsDatabase();
  await assert.rejects(calculator('go', directory), /cannot access/);
  const a = await contacts('rust', directory);
  const stale = await contacts('go', await card.contactsDatabase());
  const calc = await calculator('rust', await card.calculatorDatabase());
  addContact(a, 'A', '111');
  assert.throws(() => stale.press('>'), /Reopen/);
  const image = card.medium.databases!.contacts;
  assert.equal(calculate(calc, '6*7'), '42');
  assert.equal(card.medium.databases!.contacts, image);
  const history = card.medium.databases!.calculator;
  addContact(a, 'B', '222');
  assert.equal(card.medium.databases!.calculator, history);
  assert.deepEqual(await decodeMedium(await encodeMedium(card.medium)), card.medium);
  assert.equal((await contacts('go', await card.contactsDatabase())).press('>').caption, '#02 B');
  assert.equal((await calculator('go', await card.calculatorDatabase())).history('older').value, '42');
});

test('failed and corrupt Contacts databases never switch to local data or replace a committed image', async () => {
  const { storage, insert } = await lab();
  const card = insert(contactsOnly);
  const app = await contacts('rust', await card.contactsDatabase());
  addContact(app, 'First', '111');
  const saved = storage.getItem(mediaKey)!;
  const corrupted = structuredClone(card.medium);
  card.eject();
  const full = mount({ ...storage, setItem() { throw Error('full'); } }, saved, contactsOnly);
  const blocked = await contacts('go', await full.contactsDatabase());
  assert.throws(() => addContact(blocked, 'Second', '222'), /full/);
  assert.throws(() => blocked.press('>'), /Reopen Contacts/);
  assert.equal((await contacts('rust', await full.contactsDatabase())).press('>').caption, '#01 First');
  assert.equal(storage.getItem(mediaKey), saved);
  assert.equal(storage.getItem('tasc.app.contacts.data.v1'), null);
  full.eject();
  const bytes = from64(corrupted.databases!.contacts!);
  bytes.fill(0, 100);
  corrupted.databases!.contacts = to64(bytes);
  const snapshot = JSON.stringify(corrupted);
  storage.setItem(mediaKey, snapshot);
  const damaged = insert(contactsOnly);
  await assert.rejects(contacts('go', await damaged.contactsDatabase()), /SQLite/);
  assert.equal(storage.getItem(mediaKey), snapshot);
  assert.equal(storage.getItem('tasc.app.contacts.data.v1'), null);
});
