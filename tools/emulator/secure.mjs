// SPDX-License-Identifier: MPL-2.0
// Local QEMU only. No user flash, exported credentials or plaintext fixtures.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cartridge, importProtected } from './cartridge.mjs';
import { controls } from './contact-checks.mjs';
import { verifyProfiles } from './secure-profiles.mjs';
import { inspect, runDevice, sendBlocks } from './console.mjs';
import { buildImage, cores } from './flash.mjs';
import { mount, mediaKey } from '../../simulator/core/cartridge.ts';
import { encryptedCopy, openVolume, protectedName, readCartridge } from '../../simulator/core/protected.ts';
import { createCode, parseKey } from '../../simulator/secure.ts';
import { to64 } from '../../simulator/media.ts';
import { openWidgets, contactsReleases } from '../../simulator/core/widgets.ts';

assert.equal(process.env.TASC_FROZEN, '1');
const root = mkdtempSync(join(tmpdir(), 'tasc-protected-'));
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const app = (name, go = false) => readFileSync('/examples/' + name + '/dist/' + name + (go ? '-go' : '') + '.tasc');
const all = { apps: true, note: true, organizer: true, contacts: true, database: true, readOnly: false };
const install = (d, bytes, action = 'install') => d.manage(action, bytes, inspect(bytes).digest);
const press = async (d, k) => (await d.snapshot('key-' + k.charCodeAt(0))).event.ui;
const grant = async d => assert.equal((await d.snapshot('event-write')).event.access, 'write');
const payload = Buffer.from(Array.from({ length: 123 }, (_, i) => (83 + 17 * i) & 255));

function checkFlash(path, key) {
  const full = readFileSync(path);
  const bytes = Buffer.concat([full.subarray(0x9000, 0xf000), full.subarray(0x220000)]);
  for (const marker of ['TSS1', payload, 'Device note', 'Local person', 'SQLite format 3', 'Portable person',
    'Travel agenda', 'Private task', 'Travel note', key, key.toString('hex')]) {
    assert.ok(!bytes.includes(marker), 'Found private marker in persisted flash');
  }
}

async function browser(input, code) {
  const key = await parseKey(code);
  const storage = new Map([[protectedName('cartridge'), to64(input)]]);
  const vault = {
    getItem: name => storage.get(name) ?? null,
    setItem: (name, value) => storage.set(name, value),
    removeItem: name => storage.delete(name),
  };
  const volume = await openVolume(vault, 'cartridge', key, () => {});
  const card = mount(volume.store, volume.store.getItem(mediaKey), all);
  const guest = await openWidgets(Uint8Array.from(app('contacts', true)).buffer, contactsReleases.go.pin,
    () => 9, await card.contactsDatabase());
  assert.equal(guest.view().caption, '#01 Portable person');
  guest.press('E'); guest.paste('B'); guest.press('K'); guest.paste('9');
  assert.equal(guest.press('K').caption, '#01 Portable personB');
  await volume.flush();
  card.eject();
  volume.close();
  assert.throws(() => guest.press('F'));
  return encryptedCopy(vault);
}

const images = await Promise.all(cores.map(core => buildImage(core)));
const digests = () => images.flatMap(l => ['tasc.bin', 'qemu_flash.bin', 'tasc.elf'].map(f => hash(join(l.build, f))));
const initial = digests();

// Exercise native authentication directly, without the monitor preflight.
async function refuse(d, bytes, code) {
  await d.pm('cart begin 66');
  await d.pm('cart disk ' + bytes.length);
  await sendBlocks(d, 'cart block', bytes);
  await assert.rejects(d.pm('cart unlock ' + code), /Cannot authenticate cartridge/);
}

async function cycle(primary) {
  const secondary = cores.find(name => name !== primary);
  const layouts = [primary, secondary].map(core => images.find(image => image.core === core));
  const a = join(root, primary + '-a.bin'), b = join(root, primary + '-b.bin');
  const ka = randomBytes(32), kb = randomBytes(32);
  const code = createCode();
  let first = await cartridge(a + '.tascart', await parseKey(code));
  async function local(d, device, suffix) {
    const frame = await d.snapshot('frame');
    assert.ok(frame.device.enabled.includes('storage.protected'));
    await d.snapshot('save', 'Device note ' + suffix);
    const secret = await install(d, app('secure-note', device === b));
    assert.equal(secret.event.ui.value, 'Empty');
    await grant(d);
    assert.equal((await press(d, 'S')).value, 'Staged');
    await d.snapshot('reboot');
    await d.manage('launch', 'secure-note');
    assert.equal((await press(d, 'R')).value, 'Present');
    if (device === a) {
      await install(d, app('secure-note', true), 'update');
      assert.equal((await press(d, 'R')).value, 'Present');
    }
    await install(d, app('contacts', device === b));
    await grant(d);
    await controls(d, d.core).add('Local person ' + suffix, '0001', '#01 Local person ' + suffix);
    d.send('sync 2028-02-29 08:00');
    assert.equal((await install(d, app('tasks'))).calendar.slot, 4);
    await d.snapshot('open');
    await d.snapshot('org-left'); await d.snapshot('cal-type', 'Private task');
    await d.snapshot('open');
    assert.equal((await d.snapshot('org-left')).calendar.count, 1);
    await d.snapshot('home');
    await d.snapshot('reboot');
    d.send('sync 2028-02-29 08:00');
    await restore(d, suffix);
    checkFlash(device, device === a ? ka : kb);
    console.log('PASS', d.core, suffix, 'protected Notes, Organizer, Contacts and SDK secret, restart and flash');
  }
  async function restore(d, suffix) {
    const notes = await d.snapshot('notes');
    assert.equal(notes.note, 'Device note ' + suffix);
    assert.equal(notes.calendar.count, 1);
    const local = await d.manage('launch', 'contacts');
    assert.equal(local.event.ui.caption, '#01 Local person ' + suffix);
    assert.equal(local.event.access, 'write');
    await d.snapshot('home');
  }
  await runDevice(layouts[0], a, async d => {
    await local(d, a, 'A');
    await assert.rejects(d.pm('cart begin 1'), /protection mismatch/);
    const before = hash(a);
    await first.mount(d, all, code);
    await d.snapshot('save', 'Travel note');
    await d.snapshot('tasks'); await d.snapshot('open'); await d.snapshot('org-left');
    await d.snapshot('cal-type', 'Travel agenda'); await d.snapshot('open');
    assert.equal((await d.snapshot('org-left')).calendar.count, 1);
    assert.equal((await d.manage('launch', 'contacts')).event.access, 'read');
    await grant(d);
    await controls(d, primary).add('Portable person', '0017', '#01 Portable person');
    assert.throws(() => first.database('contacts'), /encrypted/);
    await first.eject(d);
    assert.equal(hash(a), before);
    await restore(d, 'A');
  }, ka);
  const beforeWrongKey = hash(a);
  await assert.rejects(runDevice(layouts[0], a, async () => assert.fail('Unexpected unlock'), kb), /unlock/);
  assert.equal(hash(a), beforeWrongKey);
  const tampered = readFileSync(a);
  tampered[0x220080 + 16 + 12] ^= 1; // first ciphertext byte of the boot verifier
  const damagedDevice = a + '.corrupt';
  writeFileSync(damagedDevice, tampered, { mode: 0o600 });
  const damagedHash = hash(damagedDevice);
  await assert.rejects(runDevice(layouts[0], damagedDevice, async () => assert.fail('Unexpected unlock'), ka), /unlock/);
  assert.equal(hash(damagedDevice), damagedHash);
  const bytes = await first.export();
  assert.ok(bytes.equals(readFileSync(a + '.tascart')));
  assert.equal(bytes.subarray(0, 10).toString(), 'TASCSEC/1\n');
  for (const marker of ['Travel note', 'Travel agenda', 'Portable person', 'SQLite format 3', 'TASCART/', code])
    assert.equal(bytes.includes(marker), false);
  await assert.rejects(readCartridge(bytes, await parseKey(createCode())));
  const damaged = bytes.slice().map((v, i) => i === bytes.length - 1 ? v ^ 1 : v);
  await assert.rejects(importProtected(a + '.tascart', damaged, await parseKey(code)));
  assert.equal(hash(a + '.tascart'), createHash('sha256').update(bytes).digest('hex'));
  const fromBrowser = await browser(bytes, code);
  await importProtected(b + '.tascart', fromBrowser, await parseKey(code));
  const second = await cartridge(b + '.tascart', await parseKey(code));
  await runDevice(layouts[1], b, async d => {
    await local(d, b, 'B');
    const before = hash(b);
    await refuse(d, bytes, createCode());
    await refuse(d, damaged, code);
    assert.equal(hash(b), before);
    await second.mount(d, all, code);
    const frame = await d.snapshot('notes');
    assert.equal(frame.note, 'Travel note');
    assert.equal(frame.calendar.count, 1);
    const session = await d.manage('launch', 'contacts');
    assert.equal(session.event.access, 'read');
    assert.equal(session.event.ui.caption, '#01 Portable personB');
    assert.equal(session.event.ui.value, '00179');
    await grant(d);
    await controls(d, secondary).add('Return record', '0064', '#02 Return record');
    await d.snapshot('save', 'Travel note B');
    await second.eject(d);
    assert.equal(hash(b), before);
    await restore(d, 'B');
  }, kb);
  const returned = await second.export();
  await importProtected(a + '.tascart', returned, await parseKey(code));
  await assert.rejects(importProtected(a + '.tascart', bytes, await parseKey(code)), /Stale/);
  first = await cartridge(a + '.tascart', await parseKey(code));
  await runDevice(layouts[0], a, async d => {
    const before = hash(a);
    d.send('sync 2028-02-29 08:00');
    await first.mount(d, { ...all, readOnly: true }, code);
    assert.equal((await d.snapshot('notes')).note, 'Travel note B');
    await d.manage('launch', 'contacts');
    assert.equal((await d.snapshot('event-write')).event.access, 'read');
    assert.equal((await press(d, '>')).caption, '#02 Return record');
    await first.eject(d);
    assert.equal(hash(a), before);
    await restore(d, 'A');
  }, ka);
  assert.deepEqual(await first.export(), returned);
  checkFlash(a, ka); checkFlash(b, kb);
  ka.fill(0); kb.fill(0);
  assert.deepEqual(digests(), initial);
  console.log('PASS Secure Storage', primary, 'A → browser →', secondary,
    'B → A, encrypted media, separate keys, wrong key, tamper, read-only, flash unchanged');
}
try {
  for (const core of cores) await cycle(core);
  await verifyProfiles(root);
  assert.deepEqual(digests(), initial);
} finally { rmSync(root, { recursive: true, force: true }); }
