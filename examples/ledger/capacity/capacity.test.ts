// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parsePackage } from '../../../firmware/apps/package.ts';
import { compileSchema } from '../../../sdk/sqlite.ts';
import { compileUI } from '../../../sdk/tsx.ts';
import { openWidgets } from '../../../simulator/core/widgets.ts';

const read = (file: string) => readFileSync(new URL(file, import.meta.url));
const schema = compileSchema(read('sqlite.json').toString());
const manifest = JSON.parse(read('app.json').toString());
const layout = compileUI(read('ui.tsx').toString());

for (const language of ['rust', 'go']) {
  test('64-page ' + language + ' fixture fills all positions and reopens in the other language', async () => {
    let saved: string | null = null;
    const storage = {
      getItem: () => saved,
      setItem: (_: string, value: string) => { saved = value; },
    };
    async function open(name: string) {
      const bytes = read('dist/' + name + '.tasc');
      const pkg = parsePackage(bytes);
      assert.deepEqual(pkg.manifest, { ...manifest, revision: name === 'go' ? 2 : 1 });
      const app = await openWidgets(Uint8Array.from(bytes).buffer, pkg.digest, () => 15, storage);
      assert.deepEqual(Buffer.from(app.descriptor), layout);
      return app;
    }

    const writer = await open(language);
    for (let page = 1; page <= 64; page++) {
      const view = writer.press('f');
      assert.equal(view.caption, 'Page ' + String(page).padStart(2, '0'));
      assert.equal(view.value, String(10_000_000_010 + 320 * (page - 1)));
    }
    const before = saved;
    assert.equal(writer.press('f').caption, 'Page 64');
    assert.equal(saved, before);

    const reader = await open(language === 'rust' ? 'go' : 'rust');
    assert.equal(reader.view().value, '10000000010');
    assert.equal(reader.press('3').value, '10000020170');
    assert.equal(reader.press('l').value, '10000020480');
    assert.equal(reader.press('2').value, '10000010250');
    assert.equal(saved, before);
    for (let i = 1; i <= 32; i++) assert.equal(reader.press('a').value, String(10_000_010_250 + i));

    const bytes = Buffer.from(saved!, 'base64');
    assert.deepEqual(bytes.subarray(0, 164), schema.bytes);
    assert.equal(bytes.length, 164 + 64 * 512);
    for (let i = 0; i < 2048; i++) {
      const sequence = i + 1, delta = i === 1024 ? 32 : 0;
      const offset = 164 + i * 16;
      assert.equal(bytes.readInt32LE(offset), sequence);
      assert.equal(bytes.readInt32LE(offset + 4), 100 + sequence + delta);
      assert.equal(bytes.readBigInt64LE(offset + 8), BigInt(10_000_000_000 + 10 * sequence + delta));
    }
  });
}
