// SPDX-License-Identifier: MPL-2.0
// Run the real loopback monitor inside the isolated firmware test container.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from './serve.mjs';

export async function verifyProfiles(directory) {
  const port = 4197;
  const origin = 'http://127.0.0.1:' + port;
  const close = await serve({ directory, port, protectedMode: true });
  const code = () => randomBytes(32).toString('hex');
  const keys = { A: code(), B: code(), C: code() }, cartridge = code();
  const privateState = () => ['', '-b', '-c'].map(suffix =>
    createHash('sha256').update(readFileSync(join(directory, 'secure-screen' + suffix + '.bin'))).digest('hex'));
  let revision = '', session = '';
  async function call(command, body, expected = 200, extra = {}) {
    const headers = { origin, 'X-Tasc-Console': '1', 'X-Tasc-Session': session, 'X-Tasc-Revision': revision, ...extra };
    const response = await fetch(origin + '/input/' + command, { method: 'POST', headers, body });
    assert.equal(response.status, expected, command);
    if (!response.headers.get('content-type').includes('application/json')) {
      await response.arrayBuffer();
      return;
    }
    const result = await response.json();
    if (result.session) session = result.session;
    if (typeof result.revision === 'string') revision = result.revision;
    return result;
  }
  const lock = () => call('lock', undefined, 204);
  const mount = (key, readOnly = false, status = 200) => call('cart-mount', key + JSON.stringify({
    apps: false, note: true, organizer: false, database: false, contacts: true, readOnly,
  }), status);
  const contacts = () => call('launch', 'contacts');
  const press = key => call('key-' + key.charCodeAt(0));
  async function add(id, n) {
    await call('event-write');
    await press('N');
    await call('paste', 'Person ' + id);
    await press('K');
    await call('paste', '000' + n);
    const saved = await press('K');
    assert.equal(saved.event.ui.caption, '#0' + n + ' Person ' + id);
    assert.equal(saved.event.ui.value, '000' + n);
  }
  try {
    await call('guest', '?', 400);
    for (const id of Object.keys(keys)) {
      await call('unlock', id + '0' + keys[id]);
      assert.equal((await call('home')).unit, id);
      await call('save', 'Private ' + id);
      if (id === 'A') {
        const bytes = readFileSync('/examples/contacts/dist/contacts.tasc');
        const info = await call('inspect', bytes);
        await call('install', bytes, 200, { 'X-Tasc-Digest': info.digest });
        await mount(cartridge);
        await call('save', 'Carry A');
        await contacts();
        await add(id, 1);
        await call('cart-eject');
      }
      assert.equal((await call('notes')).note, 'Private ' + id);
      await lock();
    }
    const before = privateState();
    for (const [id, core, previous, n] of [['B', 'rust', 'A', 2], ['C', 'tinygo', 'B', 3]]) {
      await call('guest', id);
      if ((await call('home')).core !== core) await call('boot-' + core);
      assert.equal((await call('notes')).note, '');
      await call('save', 'Discard this');
      await mount(keys[id], false, 422);
      const inserted = await mount(cartridge);
      assert.equal(inserted.core, core);
      assert.equal(inserted.unit, id);
      assert.equal((await call('notes')).note, 'Carry ' + previous);
      await call('save', 'Carry ' + id);
      assert.equal((await contacts()).event.ui.caption, '#01 Person A');
      if (id === 'C') assert.equal((await press('>')).event.ui.caption, '#02 Person B');
      await add(id, n);
      await call('cart-eject');
      await lock();
      await call('frame', undefined, 401);
      assert.deepEqual(privateState(), before);
      console.log('PASS', core, id, 'guest writes only to the cartridge, three private flash hashes unchanged');
    }
    await call('unlock', 'A1' + keys.A);
    assert.equal((await call('notes')).note, 'Private A');
    await mount(cartridge, true);
    assert.equal((await call('notes')).note, 'Carry C');
    await contacts();
    await press('>');
    const last = await press('>');
    assert.equal(last.event.ui.caption, '#03 Person C');
    assert.equal(last.event.ui.value, '0003');
    await call('cart-eject');
    await lock();
    for (const id of ['B', 'C']) {
      await call('unlock', id + '1' + keys[id]);
      assert.equal((await call('notes')).note, 'Private ' + id);
      await lock();
    }
    const image = readFileSync(join(directory, 'secure-portable.tascart'));
    assert.equal(image.subarray(0, 10).toString(), 'TASCSEC/1\n');
    for (const text of ['Private ', 'Carry ', 'Person ', 'SQLite format 3', 'Discard this', cartridge, ...Object.values(keys)])
      assert.ok(!image.includes(text), 'Found private marker in saved cartridge');
    console.log('PASS A → B → C → A, three contacts, portable note, private notes isolated after restart');
  } finally { await close(); }
}
