// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cartridge, encryptedExport, importProtected } from './cartridge.mjs';
import { createCode, parseKey, openBytes, sealBytes } from '../../simulator/secure.ts';
import { serialDiagnostic } from './console.mjs';
import { compileSchema } from '../../sdk/sqlite.ts';
import { sqliteCodec } from '../../simulator/wasm/sqlite.ts';
import { calculatorSchema, contactsSchema, validateContacts, decodeMedium, encodeMedium, MAX_MEDIA_BYTES, validateMedium, validateOptions } from '../../simulator/media.ts';

const options = { apps: true, note: true, organizer: true, readOnly: false };
async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tasc-card-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'sample.tascart');
  const cart = await cartridge(path);
  const bytes = await cart.export();
  const medium = await decodeMedium(bytes);
  const commands = [];
  const device = { async pm(command) { commands.push(command); } };
  return { path, cart, dir, device, bytes, medium, commands };
}

test('the cartridge format binds the catalog, title, payloads and independently reviewed packages', async t => {
  const { cart, medium, bytes } = await setup(t);
  for (const data of [bytes.subarray(0, -1), Buffer.alloc(MAX_MEDIA_BYTES + 1), Buffer.from('TASCART/2\n')])
    await assert.rejects(cart.import(data));
  const other = structuredClone(medium);
  other.apps.clock = other.apps.tasks;
  const body = JSON.stringify(other);
  const digest = createHash('sha256').update(body).digest('hex');
  await assert.rejects(cart.import(Buffer.from('TASCART/1\n' + digest + '\n' + body)), /Unrecognized/);
  assert.deepEqual(await cart.export(), bytes);
  for (const note of ['\0','\ud800', 'é'.repeat(257)]) assert.throws(() => validateMedium({ ...medium, note }));
  assert.throws(() => validateOptions({ ...options, apps: 1 }));
  assert.throws(() => validateOptions({ ...options, note: false, apps: false, organizer: false }));
  for (const idx of [0,4,8,90,3071]) {
    const rows = Buffer.alloc(3072);
    rows[idx] = 1;
    assert.throws(() => validateMedium({ ...medium, organizer: rows.toString('base64') }));
  }
});

test('one writer, no implicit install, complete files and no data in serial diagnostics', async t => {
  const { cart, path, medium, bytes, device, commands } = await setup(t);
  const photo = { name: 'Caffè.jpg', kind: 'photo', data: '/9j/2Q==' };
  const map = { name: 'area.geojson', kind: 'map', data: Buffer.from('{"type":"FeatureCollection","features":[]}').toString('base64') };
  const encode = files => encodeMedium({ ...medium, generation: 1, files });
  await assert.rejects(encode([photo,{ ...photo, name: 'caffe\u0300.JPG' }]), /Duplicate/);
  await assert.rejects(encode([{ ...photo, name: '../x' }]), /Invalid/);
  await assert.rejects(encode([{ ...photo, kind: 'database' }]), /SQLite/);
  await cart.import(await encode([photo,map]));
  const other = await cartridge(path);
  await cart.mount(device, options);
  assert.equal(commands[0], 'cart begin 7');
  assert.equal(commands.at(-1), 'cart mount');
  assert.ok(commands.every(c => c.startsWith('cart ')));
  assert.equal(cart.readFile(0).toString('base64'), photo.data);
  assert.equal(cart.readFile(1).toString('base64'), map.data);
  await assert.rejects(other.mount({ pm() {} }, options), /Eject/);
  await assert.rejects(cart.import(bytes), /Eject/);
  await assert.rejects(cart.eject({}), /not on this device/);
  const line = 'CART WRITE note ' + Buffer.from('Lunedì').toString('hex');
  assert.equal(serialDiagnostic(line), false);
  await device.mediaWrite(line);
  assert.equal((await decodeMedium(readFileSync(path))).note, 'Lunedì');
  assert.equal(cart.status().generation, 2);
  await cart.eject(device);
  assert.throws(() => cart.readFile(1));
  assert.equal(device.mediaWrite, undefined);
  await assert.rejects(other.mount(device, options), /changed outside/);
  await assert.rejects(cart.import(bytes), /Stale/);
  assert.equal(statSync(path).mode & 0o077, 0);
});

test('interruption, stale writes and failed probes preserve the previous image', async t => {
  const { cart, device, path, bytes, medium, dir } = await setup(t);
  const broken = { async pm(command) { if (command.startsWith('cart data ')) throw Error('Transfer interrupted'); } };
  await assert.rejects(cart.mount(broken, options), /interrupted/);
  assert.equal(cart.status().mounted, false);
  assert.deepEqual(await cart.export(), bytes);
  await cart.mount(device, options);
  const foreign = Buffer.from(await encodeMedium({ ...medium, generation: 1, note: 'Other device' }));
  writeFileSync(path, foreign);
  await assert.rejects(device.mediaWrite('CART WRITE note -'), /unconfirmed/);
  assert.deepEqual(readFileSync(path), foreign);
  await cart.eject(device);
  assert.deepEqual(await cart.export(), foreign);
  await cart.mount(device, { ...options, readOnly: true });
  await assert.rejects(device.mediaWrite('CART WRITE organizer 00'), /unconfirmed/);
  await cart.eject(device);
  assert.deepEqual(await cart.export(), foreign);
  writeFileSync(path, 'corrupted');
  const repair = await cartridge(path);
  assert.ok(repair.status().error);
  assert.equal(readFileSync(path, 'utf8'), 'corrupted');
  await repair.import(foreign);
  assert.deepEqual(await repair.export(), foreign);
  const backup = readdirSync(dir).find(name => name.endsWith('.bak'));
  assert.equal(readFileSync(join(dir, backup), 'utf8'), 'corrupted');
});

const selected = { apps: false, note: false, organizer: false, database: true, readOnly: false };

test('only the pinned Calculator schema can promote v1 to v2 and the driver transfers the exact SQLite bytes', async t => {
  const { cart, device, bytes, medium, commands } = await setup(t);
  const schema = compileSchema(readFileSync(new URL('../../examples/calculator/sqlite.json', import.meta.url), 'utf8'));
  assert.deepEqual(Buffer.from(calculatorSchema()), schema.bytes);
  const db = await sqliteCodec();
  const image = Buffer.from(db.encode(calculatorSchema(), new Uint8Array(512)));
  const line = 'CART WRITE calculator ' + image.toString('hex');
  assert.equal(serialDiagnostic(line), false);
  assert.equal(serialDiagnostic('WIDGET calculator 0 4 write 43427e 43616c 3432 36202a2037'), false);
  assert.throws(() => cart.database('calculator'));
  assert.throws(() => validateOptions({ ...selected, database: 1 }));
  await cart.mount(device, selected);
  assert.equal(commands[0], 'cart begin 16');
  assert.equal(cart.status().calculatorBytes, 0);
  await device.mediaWrite(line);
  assert.deepEqual(cart.database('calculator'), image);
  await cart.eject(device);
  assert.equal(device.mediaApps, undefined);
  const updated = await cart.export();
  assert.equal(bytes.subarray(0, 10).toString(), 'TASCART/1\n');
  assert.equal(updated.subarray(0, 10).toString(), 'TASCART/2\n');
  const current = await decodeMedium(updated);
  assert.deepEqual(current, { ...medium, generation: 1, databases: { calculator: image.toString('base64') } });
  await assert.rejects(cart.import(bytes), /Stale/);
  commands.length = 0;
  await cart.mount(device, { ...selected, readOnly: true });
  assert.equal(commands[0], 'cart begin 24');
  assert.equal(commands[1], 'cart file calculator ' + image.length + ' ' + createHash('sha256').update(image).digest('hex'));
  assert.equal(commands.slice(2, -1).map(cmd => cmd.slice('cart data '.length)).join(''), image.toString('hex'));
  await assert.rejects(device.mediaWrite(line), /unconfirmed/);
  await cart.eject(device);
  assert.deepEqual(await cart.export(), updated);
  await cart.mount(device, options);
  assert.throws(() => cart.database('calculator'));
  await assert.rejects(device.mediaWrite(line), /unconfirmed/);
  await cart.eject(device);
  assert.deepEqual(await cart.export(), updated);
});

test('host rejects conflicting headers, unowned databases, malformed, altered and noncanonical images before replacement', async t => {
  const { cart, device, medium, bytes } = await setup(t);
  function frame(version, databases) {
    const body = JSON.stringify({ ...medium, generation: 1, databases });
    return Buffer.from('TASCART/' + version + '\n' + createHash('sha256').update(body).digest('hex') + '\n' + body);
  }
  const image = Buffer.from((await sqliteCodec()).encode(calculatorSchema(), new Uint8Array(512)));
  const valid = { calculator: image.toString('base64') };
  await assert.rejects(cart.import(frame(1, valid)), /version/);
  await assert.rejects(cart.import(frame(2, undefined)), /version/);
  for (const databases of [{}, null, { contacts: valid.calculator }, { ...valid, extra: true }, { calculator: '' }])
    await assert.rejects(cart.import(frame(2, databases)));
  for (const offset of [0, 60, 100, 620]) {
    const altered = Buffer.from(image);
    altered[offset] ^= 1;
    await assert.rejects(cart.import(frame(2, { calculator: altered.toString('base64') })));
  }
  await cart.mount(device, selected);
  await assert.rejects(device.mediaWrite('CART WRITE calculator 00'), /unconfirmed/);
  await cart.eject(device);
  assert.deepEqual(await cart.export(), bytes);
});

test('v3 routes the selected SQLite owners independently and preserves both on an upgrade', async t => {
  const { cart, device, medium, commands } = await setup(t);
  const schema = compileSchema(readFileSync(new URL('../../examples/contacts/sqlite.json', import.meta.url), 'utf8'));
  assert.deepEqual(Buffer.from(contactsSchema()), schema.bytes);
  const db = await sqliteCodec();
  const calculator = Buffer.from(db.encode(calculatorSchema(), new Uint8Array(512)));
  const rows = Buffer.alloc(2048);
  rows.write('Last', 63 * 32);
  rows.write('+111', 63 * 32 + 16);
  const contacts = Buffer.from(db.encode(contactsSchema(), rows));
  const selected = { apps: false, note: false, organizer: false, contacts: true, readOnly: false };
  await cart.mount(device, { ...selected, database: true });
  assert.equal(commands[0], 'cart begin 48');
  assert.deepEqual(device.mediaApps, ['calculator', 'contacts']);
  await device.mediaWrite('CART WRITE calculator ' + calculator.toString('hex'));
  await device.mediaWrite('CART WRITE contacts ' + contacts.toString('hex'));
  assert.deepEqual(cart.database('calculator'), calculator);
  assert.equal(cart.status().contactsBytes, contacts.length);
  await device.mediaWrite('CART WRITE calculator ' + calculator.toString('hex'));
  assert.deepEqual(cart.database('contacts'), contacts);
  await cart.eject(device);
  const bytes = await cart.export();
  assert.equal(bytes.subarray(0, 10).toString(), 'TASCART/3\n');
  const databases = { calculator: calculator.toString('base64'), contacts: contacts.toString('base64') };
  assert.deepEqual(await decodeMedium(bytes), { ...medium, generation: 3, databases });
  const downgraded = Buffer.from(bytes);
  downgraded[8] = 50;
  await assert.rejects(decodeMedium(downgraded), /version/);
  await assert.rejects(encodeMedium({ ...medium, databases: { contacts: databases.calculator } }));
  commands.length = 0;
  await cart.mount(device, { ...selected, readOnly: true });
  assert.equal(commands[0], 'cart begin 40');
  assert.match(commands[1], /^cart file contacts /);
  assert.deepEqual(device.mediaApps, ['contacts']);
  assert.throws(() => cart.database('calculator'));
  await assert.rejects(device.mediaWrite('CART WRITE contacts ' + contacts.toString('hex')), /unconfirmed/);
  await cart.eject(device);
  assert.deepEqual(await cart.export(), bytes);
});

test('reject invalid names, phones and hidden bytes in the last Contacts window', async t => {
  const { medium } = await setup(t);
  const db = await sqliteCodec();
  for (const [name, phone] of [['', '1'], ['_', '1'], ['A ', '2'], ['B', '+'], ['C', '1+2'], ['A\0B', '1'], ['A', '1\0x']]) {
    const rows = Buffer.alloc(2048);
    rows.write(name, 2016);
    rows.write(phone, 2032);
    assert.throws(() => validateContacts(rows));
    const contacts = Buffer.from(db.encode(contactsSchema(), rows)).toString('base64');
    await assert.rejects(encodeMedium({ ...medium, databases: { contacts } }), /[Cc]ontact/);
  }
});

test('the protected UART exchanges sealed images and confirms only authenticated saves', async t => {
  const { dir, device, commands } = await setup(t);
  const path = join(dir, 'protected.tascart');
  const code = createCode(), key = await parseKey(code);
  const card = await cartridge(path, key);
  const before = encryptedExport(path);
  device.protected = true;
  await card.mount(device, options, code);
  const blocks = commands.filter(line => line.startsWith('cart block '));
  assert.ok(blocks.length > 1);
  assert.ok(blocks.every(line => Buffer.byteLength('pm ' + line + '\n') <= 128));
  assert.deepEqual(Buffer.from(blocks.map(line => line.slice(11)).join(''), 'hex'), before);
  assert.ok(!commands.some(line => /^cart (file|data) /.test(line)));
  const medium = await decodeMedium(await openBytes(before, key, 'cartridge'));
  medium.generation++;
  medium.note = 'Authenticated save';
  const after = Buffer.from(await sealBytes(await encodeMedium(medium), key, 'cartridge'));
  await device.mediaWrite('CART WRITE sealed ' + after.toString('hex'));
  assert.deepEqual(encryptedExport(path), after);
  const bad = Buffer.from(after);
  bad[bad.length - 1] ^= 1;
  await assert.rejects(device.mediaWrite('CART WRITE sealed ' + bad.toString('hex')), /unconfirmed/);
  assert.deepEqual(encryptedExport(path), after);
  await card.eject(device);
});

test('protected media and recovery copies stay sealed, and mismatched devices cannot mount them', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tasc-sealed-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'card.tascart');
  const first = await parseKey(createCode()), second = await parseKey(createCode());
  const card = await cartridge(path, first);
  const original = encryptedExport(path);
  await assert.rejects(card.mount({ protected: false }, options), /mismatch/);
  await assert.rejects(cartridge(path, second), /Cannot unlock/);
  const { bytes } = await setup(t);
  await assert.rejects(importProtected(path, bytes, first));
  assert.deepEqual(encryptedExport(path), original);
  const replacement = await (await cartridge(join(dir, 'new.tascart'), second)).export();
  await importProtected(path, replacement, second);
  assert.deepEqual(encryptedExport(path), Buffer.from(replacement));
  const backups = readdirSync(dir).filter(name => name.endsWith('.bak'));
  assert.equal(backups.length, 1);
  assert.deepEqual(encryptedExport(join(dir, backups[0])), original);
  for (const name of readdirSync(dir)) {
    const saved = readFileSync(join(dir, name));
    assert.equal(saved.includes('TASCART/'), false);
    assert.equal(saved.includes('SQLite format 3'), false);
    assert.equal(saved.subarray(0, 10).toString(), 'TASCSEC/1\n');
  }
});

test('guest access needs existing authenticated media and cannot replace another locked cartridge', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tasc-guest-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'locked.tascart');
  const first = await parseKey(createCode()), other = await parseKey(createCode());
  await assert.rejects(cartridge(path, first, { existingOnly: true }));
  assert.deepEqual(readdirSync(dir), []);
  const media = await cartridge(join(dir, 'original.tascart'), first);
  const bytes = await media.export();
  await importProtected(path, bytes, first, { requirePreviousKey: true });
  const guest = await cartridge(path, first, { existingOnly: true });
  assert.deepEqual(await guest.export(), bytes);
  const alternate = await cartridge(join(dir, 'alternate.tascart'), other);
  await assert.rejects(importProtected(path, await alternate.export(), other, { requirePreviousKey: true }),
    /cannot replace/);
  assert.deepEqual(encryptedExport(path), Buffer.from(bytes));
  assert.equal(readdirSync(dir).filter(name => name.endsWith('.bak')).length, 0);
});
