// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { mount, mediaKey } from './cartridge.ts';
import { openWidgets, contactsReleases, calculatorReleases, type WidgetApp } from './widgets.ts';
import { appIds, createMedium, encodeMedium } from '../media.ts';
import { readCartridge as unseal } from './protected.ts';
import { createCode, parseKey, sealBytes, openBytes } from '../secure.ts';

async function seal(medium: Awaited<ReturnType<typeof createMedium>>, key: CryptoKey) {
  return sealBytes(await encodeMedium(medium), key, 'cartridge');
}

const sample = (app: string, suffix = '') =>
  Uint8Array.from(readFileSync(new URL('../../examples/' + app + '/dist/' + app + suffix + '.tasc', import.meta.url))).buffer;


async function blank() {
  const medium = await createMedium(appIds.map(id => sample(id)));
  medium.note = 'Synthetic note for a protected snapshot';
  return medium;
}

// The callback is a trusted host-side test driver. The actual guests have only
// the existing page/query ABI and see their own rows. No localStorage writes.
async function useContacts(bytes: Uint8Array, key: CryptoKey, language: 'rust' | 'go',
  readOnly: boolean, visit: (app: WidgetApp) => void) {
  const medium = await unseal(bytes, key);
  let snapshot = JSON.stringify(medium);
  const card = mount({
    getItem: name => name === mediaKey ? snapshot : null,
    setItem(name, value) { assert.equal(name, mediaKey); snapshot = value; },
    removeItem() { assert.fail('Unexpected deletion'); },
  }, snapshot, { contacts: true, apps: false, note: false, organizer: false, readOnly });
  try {
    const db = await card.contactsDatabase();
    const app = await openWidgets(sample('contacts', language === 'rust' ? '' : '-go'),
      contactsReleases[language].pin, () => 9, db);
    visit(app);
    if (card.medium.generation === medium.generation) return bytes;
    assert.equal(readOnly, false);
    return await seal(card.medium, key);
  } finally { card.eject(); snapshot = ''; }
}

function find(app: WidgetApp, name: string) {
  app.press('F');
  app.paste(name);
  return app.press('K');
}

test('two independent unlocks, unchanged Rust and Go Contacts guests, 64 rows, A → B → A', async () => {
  const recovery = createCode();
  const a = await parseKey(recovery);
  const b = await parseKey(recovery);
  assert.notEqual(a, b);
  assert.equal(a.extractable, false);
  const start = await seal(await blank(), a);
  const fromA = await useContacts(start, a, 'rust', false, guest => {
    for (let i = 1; i <= 64; i++) {
      const n = String(i).padStart(2, '0');
      guest.press('N'); guest.paste('Sample' + n); guest.press('K'); guest.paste('000' + n);
      assert.equal(guest.press('K').caption, '#' + n + ' Sample' + n);
    }
  });
  const fromB = await useContacts(fromA, b, 'go', false, guest => {
    assert.equal(find(guest, 'Sample17').value, '00017');
    assert.equal(find(guest, 'Sample64').value, '00064');
    guest.press('E'); guest.paste('B'); guest.press('K'); guest.paste('9');
    assert.equal(guest.press('K').caption, '#64 Sample64B');
  });
  const back = await useContacts(fromB, a, 'rust', true, guest => {
    assert.deepEqual(find(guest, 'Sample64B'), { caption: '*64 Sample64B', value: '000649' });
    for (const action of 'NED') assert.throws(() => guest.press(action), /Read-only/);
  });
  assert.equal(back, fromB);
  const current = await unseal(back, a);
  assert.equal(current.generation, 65);
  const values = [current.note, current.id, current.databases!.contacts!, 'TASCART/3', 'SQLite format 3'];
  for (const value of values) assert.equal(Buffer.from(back).includes(value), false);
});

test('wrong cartridge key, plaintext, mutations and truncation fail before use', async () => {
  const key = await parseKey(createCode());
  const medium = await blank();
  const bytes = await seal(medium, key);
  const denied = /Cannot open protected storage/;
  await assert.rejects(unseal(bytes, await parseKey(createCode())), denied);
  await assert.rejects(unseal(await encodeMedium(medium), key), denied);
  for (const pos of [0, 20, 35, 75, bytes.length - 1]) {
    const bad = bytes.slice();
    bad[pos] ^= 1;
    await assert.rejects(unseal(bad, key), denied);
  }
  await assert.rejects(unseal(bytes.slice(0, -1), key), denied);
  assert.notDeepEqual(bytes, await seal(medium, key));
  assert.deepEqual(await unseal(bytes, key), medium);
});

test('unlocking the cartridge does not authorize Calculator to open Contacts', async () => {
  const key = await parseKey(createCode());
  const snapshot = JSON.stringify(await unseal(await seal(await blank(), key), key));
  const card = mount({ getItem: () => snapshot, setItem: () => assert.fail(), removeItem: () => assert.fail() },
    snapshot, { contacts: true, apps: false, note: false, organizer: false, readOnly: false });
  try {
    await assert.rejects(openWidgets(sample('calculator'), calculatorReleases.rust.pin,
      () => 9, await card.contactsDatabase()), /cannot access/);
  } finally { card.eject(); }
});

test('a valid protected snapshot cannot be moved between device roles or treated as a cartridge', async () => {
  const key = await parseKey(createCode());
  const plain = await encodeMedium(await blank());
  const snapshot = await sealBytes(plain, key, 'device-a');
  assert.deepEqual(await openBytes(snapshot, key, 'device-a'), plain);
  await assert.rejects(openBytes(snapshot, key, 'device-b'));
  await assert.rejects(unseal(snapshot, key));
  for (const invalid of ['', '123456', '0'.repeat(64), 'x'.repeat(64)]) await assert.rejects(parseKey(invalid));
});
