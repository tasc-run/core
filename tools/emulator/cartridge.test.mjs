// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cartridge } from './cartridge.mjs';
import { serialDiagnostic } from './console.mjs';
import { decodeMedium, encodeMedium, MAX_MEDIA_BYTES, validateMedium, validateOptions } from '../../simulator/media.ts';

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
