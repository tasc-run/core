// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parsePackage } from '../../firmware/apps/package.ts';
import { compileSchema } from '../../sdk/sqlite.ts';
import { compileUI } from '../../sdk/tsx.ts';
import { contactsReleases, openWidgets } from '../../simulator/core/widgets.ts';

const read = (file: string) => readFileSync(new URL(file, import.meta.url));
const layout = compileUI(read('ui.tsx').toString());
const descriptor = compileSchema(read('sqlite.json').toString()).bytes;
const manifest = JSON.parse(read('app.json').toString());

function directory() {
  let stored: string | null = null;
  let writes = 0;
  const storage = {
    getItem: () => stored,
    setItem(_key: string, value: string) { stored = value; writes++; },
  };
  async function load(language: keyof typeof contactsReleases) {
    const {url, pin} = contactsReleases[language];
    const bytes = read('dist/' + url.slice(3));
    const pkg = parsePackage(bytes);
    assert.deepEqual(pkg.manifest, { ...manifest, revision: language === 'rust' ? 1 : 2 });
    const app = await openWidgets(Uint8Array.from(bytes).buffer, pin, () => 15, storage);
    assert.deepEqual(Buffer.from(app.descriptor), layout);
    return app;
  }
  return {load, writes: () => writes, bytes: () => Buffer.from(stored!, 'base64')};
}

for (const language of ['rust', 'go'] as const) {
  test(language + ' validates whole fields, cancels drafts and confirms deletion', async () => {
    const db = directory();
    const app = await db.load(language);
    const {press, paste} = app;
    assert.equal(app.view().caption, 'No contacts');
    press('N');
    assert.equal(press('K').caption, 'Name required');
    assert.throws(() => paste('Renée'), /ASCII/);
    paste('  Ada  ');
    press('K');
    assert.equal(press('K').caption, 'Phone required');
    assert.equal(paste('12x').caption, 'Phone invalid');
    assert.equal(paste('+').value, '+');
    assert.equal(press('K').caption, 'Phone required');
    paste('123456789012345');
    assert.deepEqual(paste('7'), {caption:'Phone / max 16', value:'+123456789012345'});
    assert.equal(db.writes(), 0);
    assert.deepEqual(press('K'), {caption:'#01 Ada', value:'+123456789012345'});
    assert.equal(app.copy(), '+123456789012345');
    press('E');
    press('B');
    paste('am');
    press('K');
    press('B');
    assert.equal(press('X').caption, '#01 Ada');
    press('D');
    press('D');
    press('X');
    assert.equal(db.writes(), 1);
    press('D');
    assert.equal(press('K').caption, 'Removed');
    assert.equal(db.writes(), 2);
    assert.equal((await db.load(language)).view().caption, 'No contacts');
    assert.ok(db.bytes().subarray(164).every(b => b === 0));
  });

  test(language + ' searches 64 records, reopens in the other language and reuses a hole', async () => {
    const db = directory();
    const {press,paste} = await db.load(language);
    const id = (n: number) => String(n).padStart(2, '0');
    for (let n = 1; n <= 64; n++) {
      press('N');
      paste('AAAAAAAAAAAAAA' + id(n));
      press('K');
      paste('00000000000000' + id(n));
      assert.equal(press('K').caption, '#' + id(n) + ' AAAAAAAAAAAAAA' + id(n));
    }
    const before = db.bytes();
    assert.deepEqual(before.subarray(0,164), descriptor);
    assert.equal(before.length, 164 + 4 * 512);
    press('N'); paste('Extra'); press('K'); paste('999');
    assert.equal(press('K').caption, 'Directory full');
    for (const needle of ['aaaaaaaB', '6400', '0000000000000099']) {
      press('F'); paste(needle);
      assert.equal(press('K').caption, 'Find / no matches');
      press('X');
    }
    assert.equal(press('>').caption, '#01 AAAAAAAAAAAAAA01');
    assert.equal(press('<').caption, '#64 AAAAAAAAAAAAAA64');
    press('F'); paste('Aa64');
    assert.equal(press('K').caption, '*64 AAAAAAAAAAAAAA64');
    assert.equal(press('>').caption, '*64 AAAAAAAAAAAAAA64');
    assert.equal(press('<').caption, '*64 AAAAAAAAAAAAAA64');
    const other = await db.load(language === 'rust' ? 'go' : 'rust');
    other.press('F'); other.paste('0000000000000017');
    assert.equal(other.press('K').caption, '*17 AAAAAAAAAAAAAA17');
    assert.equal(db.writes(), 64);
    assert.deepEqual(before,db.bytes());
    other.press('D'); other.press('K');
    other.press('N'); other.paste('Test'); other.press('K'); other.paste('0123');
    assert.equal(other.press('K').caption, '#17 Test');
    const expected = Buffer.from(before);
    const pos = 164 + 16 * 32;
    expected.fill(0, pos, pos + 32);
    expected.write('Test', pos);
    expected.write('0123', pos + 16);
    assert.deepEqual(db.bytes(), expected);
    const restored = await db.load(language);
    restored.press('F'); restored.paste('test');
    assert.deepEqual(restored.press('K'), {caption:'*17 Test',value:'0123'});
  });
}
