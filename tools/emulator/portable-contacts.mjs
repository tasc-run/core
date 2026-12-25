// SPDX-License-Identifier: MPL-2.0
// The only thing that moves between independent flash images is the .tascart.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cartridge } from './cartridge.mjs';
import { checkContacts, controls } from './contact-checks.mjs';
import { inspect, runDevice } from './console.mjs';
import { buildImage, cores } from './flash.mjs';
import { mount, mediaKey } from '../../simulator/core/cartridge.ts';
import { contactsReleases, openWidgets } from '../../simulator/core/widgets.ts';
import { decodeMedium, encodeMedium } from '../../simulator/media.ts';

assert.equal(process.env.TASC_FROZEN, '1', 'Run with both firmware builds frozen');
const dir = mkdtempSync(join(tmpdir(), 'tasc-addresses-'));
const options = { apps: false, note: false, organizer: false, contacts: true, readOnly: false };
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const app = suffix => readFileSync('/examples/contacts/dist/contacts' + suffix + '.tasc');
const digits = n => String(n).padStart(2, '0');

async function browser(bytes, visit) {
  const values = new Map([[mediaKey, JSON.stringify(await decodeMedium(bytes))]]);
  const store = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  const card = mount(store, store.getItem(mediaKey), options);
  const guest = await openWidgets(Uint8Array.from(app('')).buffer, contactsReleases.rust.pin,
    () => 9, await card.contactsDatabase());
  visit(guest);
  const next = await encodeMedium(card.medium);
  card.eject();
  assert.throws(() => guest.press('>'), /unavailable/);
  return Buffer.from(next);
}

async function roundtrip(primary) {
  const secondary = cores.find(name => name !== primary);
  const layouts = [await buildImage(primary), await buildImage(secondary)];
  const hashes = () => layouts.flatMap(layout => ['tasc.bin', 'tasc.elf', 'qemu_flash.bin']
    .map(name => hash(join(layout.build, name))));
  const frozen = hashes();
  const a = join(dir, primary + '-a.bin'), b = join(dir, primary + '-b.bin');
  const first = await cartridge(a + '.tascart'), second = await cartridge(b + '.tascart');
  const rows = [];
  const check = card => checkContacts(dir, card.database('contacts'), rows);
  // Fill all four windows through the browser guest, leaving one hole at the page boundary.
  await first.import(await browser(await first.export(), guest => {
    for (let n = 1; n <= 64; n++) {
      const name = 'Test' + digits(n), phone = '+100' + digits(n);
      guest.press('N');
      guest.paste(name);
      guest.press('K');
      guest.paste(phone);
      assert.equal(guest.press('K').caption, '#' + digits(n) + ' ' + name);
      rows.push([name, phone]);
    }
    guest.press('F');
    guest.paste('Test17');
    assert.equal(guest.press('K').caption, '*17 Test17');
    guest.press('D');
    assert.equal(guest.press('K').caption, 'Removed');
    rows[16] = null;
  }));

  async function visit(index, setup, operation) {
    const path = index ? b : a, card = index ? second : first;
    const label = index ? 'Local B' : 'Local A';
    await runDevice(layouts[index], path, async d => {
      const helper = controls(d, index ? secondary : primary);
      if (setup) {
        const bytes = app(index ? '-go' : '');
        await d.manage('install', bytes, inspect(bytes).digest);
        assert.equal((await d.snapshot('event-write')).event.access, 'write');
        await helper.add(label, '000' + index, '#01 ' + label);
      }
      const baseline = hash(path);
      await card.mount(d, setup ? { ...options, database: true, apps: true, note: true, organizer: true }
        : { ...options, readOnly: true });
      const opened = await d.manage('launch', 'contacts');
      assert.equal(opened.event.access, 'read');
      helper.checkFrame(opened, '#01 Test01', '+10001');
      check(card);
      await operation(d, helper);
      check(card);
      await card.eject(d);
      assert.throws(() => card.database('contacts'));
      assert.equal(hash(path), baseline, 'portable session changed device flash');
      const local = await d.manage('launch', 'contacts');
      assert.equal(local.event.access, 'write');
      helper.checkFrame(local, '#01 ' + label, '000' + index);
    });
  }

  await visit(0, true, async (d, { add, measure }) => {
    assert.equal((await d.snapshot('event-write')).event.access, 'write');
    await add('From A', '0017', '#17 From A');
    rows[16] = ['From A', '0017'];
    await add('Overflow', '999', 'Directory full');
    await measure('portable-full');
  });
  const fromA = await first.export();
  await second.import(fromA);
  await visit(1, true, async (d, { press, type, measure }) => {
    await press('F');
    await type('From A');
    await press('K', '*17 From A', '0017');
    assert.equal((await d.snapshot('event-write')).event.access, 'write');
    await press('F');
    await type('Test64');
    await press('K', '*64 Test64', '+10064');
    await press('E');
    await type('B');
    await press('K');
    await type('9');
    await press('K', '#64 Test64B', '+100649');
    rows[63] = ['Test64B', '+100649'];
    check(second);
    await press('F');
    await type('Test16');
    await press('K', '*16 Test16');
    await press('D', 'Delete? OK / Esc');
    await press('K', 'Removed');
    rows[15] = null;
    await measure('portable-edited');
  });
  const fromB = await second.export();
  await first.import(fromB);
  await assert.rejects(first.import(fromA), /Stale/);
  await visit(0, false, async (d, { press, type }) => {
    assert.equal((await d.snapshot('event-write')).event.access, 'read');
    for (const key of 'NED') assert.ok((await d.snapshot('key-' + key.charCodeAt(0))).event.error);
    for (const [name, caption, value] of [
      ['Test16', 'Find / no matches'], ['From A', '*17 From A', '0017'],
      ['Test33', '*33 Test33', '+10033'], ['Test49', '*49 Test49', '+10049'],
      ['Test64B', '*64 Test64B', '+100649'],
    ]) {
      await press('F');
      await type(name);
      await press('K', caption, value);
      await press('X');
    }
  });
  assert.deepEqual(await first.export(), fromB);
  assert.deepEqual(await browser(fromB, guest => {
    guest.press('F');
    guest.paste('Test64B');
    assert.equal(guest.press('K').value, '+100649');
  }), fromB);
  assert.deepEqual(hashes(), frozen);
  console.log('PASS Contacts SQLite cartridge', primary, 'A →', secondary,
    'B → A, four windows, 64 slots, edit, delete, cold boot, read only, local books, Wasm, flash and integrity');
}
try { for (const core of cores) await roundtrip(core); }
finally { rmSync(dir, { recursive: true, force: true }); }
