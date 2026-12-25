// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cartridge } from './cartridge.mjs';
import { serialDiagnostic } from './console.mjs';
import { compileSchema } from '../../sdk/sqlite.ts';
import { sqliteCodec } from '../../simulator/wasm/sqlite.ts';
import { calculatorSchema, decodeMedium, encodeMedium, MAX_MEDIA_BYTES, validateMedium, validateOptions } from '../../simulator/media.ts';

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
  assert.throws(() => cart.calculatorDatabase());
  assert.throws(() => validateOptions({ ...selected, database: 1 }));
  await cart.mount(device, selected);
  assert.equal(commands[0], 'cart begin 16');
  assert.equal(cart.status().calculatorBytes, 0);
  await device.mediaWrite(line);
  assert.deepEqual(cart.calculatorDatabase(), image);
  await cart.eject(device);
  assert.equal(device.mediaCalculator, false);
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
  assert.throws(() => cart.calculatorDatabase());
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
