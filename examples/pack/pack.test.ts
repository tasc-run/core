// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parsePackage } from '../../firmware/apps/package.ts';
import { compileSchema } from '../../sdk/sqlite.ts';
import { compileUI } from '../../sdk/tsx.ts';
import { openWidgets } from '../../simulator/core/widgets.ts';

const read = (file: string) => readFileSync(new URL(file, import.meta.url));
const layout = compileUI(read('ui.tsx').toString());
const descriptor = compileSchema(read('sqlite.json').toString()).bytes;
const manifest = JSON.parse(read('app.json').toString());
const pins = {
  rust: 'cbf5a43d594a17a8ad0ec368db3a1169a7960071b75769ef869633044ca9a33d',
  go: '46185b89ad91f39a4eed1fd16f94d3fede2aeb1b77bc6f7d959baf2c43b22564',
};

function trip() {
  let stored: string | null = null;
  let writes = 0;
  const storage = {
    getItem: () => stored,
    setItem(key: string, value: string) {
      assert.equal(key, 'tasc.app.pack.data.v1');
      stored = value;
      writes++;
    },
  };
  async function load(language: keyof typeof pins) {
    const bytes = read(language === 'rust' ? 'dist/pack.tasc' : 'dist/pack-go.tasc');
    const pkg = parsePackage(bytes);
    const { instance } = await WebAssembly.instantiate(Uint8Array.from(pkg.wasm).buffer, { tasc: {} });
    (instance.exports._initialize as undefined | (() => void))?.();
    const { memory, tasc_sqlite } = instance.exports as { memory: WebAssembly.Memory, tasc_sqlite(): number };
    assert.deepEqual(Buffer.from(memory.buffer, tasc_sqlite(), 164), descriptor);
    assert.deepEqual(pkg.manifest, { ...manifest, revision: language === 'rust' ? 1 : 2 });
    const app = await openWidgets(Uint8Array.from(bytes).buffer, pins[language], () => 15, storage);
    assert.deepEqual(Buffer.from(app.descriptor), layout);
    return app;
  }
  return { load, writes: () => writes, bytes: () => Buffer.from(stored!, 'base64') };
}

for (const language of ['rust', 'go'] as const) {
  const other = language === 'rust' ? 'go' : 'rust';
  test(language + ' keeps edits private until OK and rejects partial input', async () => {
    const db = trip();
    const app = await db.load(language);
    const {press, paste} = app;
    assert.deepEqual(app.view(), {caption: 'Empty list / New', value: '_'});
    assert.throws(() => app.copy(), /Nothing to copy/);
    assert.equal(press('N').caption, 'Item / OK save');
    assert.throws(() => paste('Renée'), /ASCII/);
    paste('  ');
    assert.equal(press('K').caption, 'Item / required');
    paste('Passport  ');
    assert.deepEqual(paste('123456'), {caption: 'Item / max 16', value: '  Passport  '});
    assert.deepEqual(press('K'), {caption: '01 [ ] 00/01 packed', value: 'Passport'});
    assert.equal(app.copy(), 'Passport');
    assert.equal(press('T').caption, '01 [x] 01/01 packed');
    press('E');
    assert.equal(press('B').value, 'Passpor');
    paste('ts');
    for (const action of 'DNT<>R') assert.equal(press(action).value, 'Passports');
    assert.equal(press('X').value, 'Passport');
    assert.equal(db.writes(), 2);
    press('E');
    paste('s');
    assert.deepEqual(press('K'), {caption: '01 [x] 01/01 packed', value: 'Passports'});
    assert.equal(press('T').caption, '01 [ ] 00/01 packed');
    assert.equal(press('D').caption, 'Delete? OK / Esc');
    press('X');
    assert.equal(app.copy(), 'Passports');
    press('D');
    assert.equal(press('K').caption, 'Empty list / New');
    assert.equal((await db.load(other)).view().caption, 'Empty list / New');
  });

  test(language + ' fills all rows, reopens in ' + other + ' and reuses a list', async () => {
    const db = trip();
    const app = await db.load(language);
    const name = (n: number) => 'Travel supply ' + String(n).padStart(2, '0');
    for (let i = 1; i <= 16; i++) {
      app.press('N');
      app.paste(name(i));
      assert.equal(app.press('K').value, name(i));
      app.press('T');
    }
    const before = db.bytes();
    const expected = Buffer.alloc(512);
    for (let i = 0; i < 16; i++) {
      expected.write(name(i + 1), i * 17);
      expected[i * 17 + 16] = 1;
    }
    assert.deepEqual(before, expected);
    assert.equal(app.press('N').caption, 'List full / 16');
    app.paste('extra');
    app.press('K');
    assert.deepEqual(db.bytes(), before);
    const reopened = await db.load(other);
    const {press} = reopened;
    assert.deepEqual(reopened.view(), {caption:'01 [x] 16/16 packed', value:name(1)});
    assert.equal(press('<').value, name(16));
    assert.equal(press('>').value, name(1));
    assert.equal(press('R').caption, 'Uncheck all? OK/Esc');
    assert.equal(press('X').caption, '01 [x] 16/16 packed');
    assert.equal(db.writes(), 32);
    press('D');
    assert.equal(press('>').value, name(1));
    assert.deepEqual(press('K'), {caption:'01 [x] 15/15 packed', value:name(2)});
    expected.copyWithin(0, 17, 16 * 17);
    expected.fill(0, 15 * 17);
    assert.deepEqual(db.bytes(), expected);
    press('R');
    assert.equal(press('K').caption, '01 [ ] 00/15 packed');
    for (let i = 0; i < 15; i++) expected[i * 17 + 16] = 0;
    assert.deepEqual(db.bytes(), expected);
    press('N');
    reopened.paste('Tickets');
    assert.equal(press('K').caption, '16 [ ] 00/16 packed');
    const again = await db.load(language);
    assert.equal(again.view().value, name(2));
    for (let i = 3; i <= 16; i++) assert.equal(again.press('>').value, name(i));
    assert.equal(again.press('>').value, 'Tickets');
  });
}
