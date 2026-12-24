// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { launch as instantiate, type Language, type Storage } from './host.ts';

const directory = process.argv[2] === '--bundled' ? new URL('../../firmware/apps/', import.meta.url) : undefined;
const launch = (language: Language, storage: Storage) => instantiate(language, storage, directory);

const encode = (text: string) => new TextEncoder().encode(text);
let saved: Uint8Array = new Uint8Array();
let writes = 0;
const storage: Storage = {
  write(bytes) { ++writes; saved = bytes; return bytes.length; },
  read() { return saved; },
};
for (const [language, other] of [['rust', 'go'], ['go', 'rust']] as const) {
  const app = await launch(language, storage);
  assert.equal(app.memory, 65536);
  assert.deepEqual(app.load(), encode(''));
  for (const data of [encode('Caffè a Torino\nOre 08:30\n🌍'), encode('è'.repeat(256))]) {
    assert.equal(app.save(data), data.length);
    const reader = await launch(other, storage);
    assert.deepEqual(reader.load(), data);
    const before = writes;
    for (const invalid of [encode('a'.repeat(513)), encode('a\0b'), encode('\t'),
      encode('\u009f'), Uint8Array.of(0xc0, 0x80), Uint8Array.of(0xed, 0xa0, 0x80)]) {
      assert.equal(app.save(invalid), -1);
    }
    assert.equal(writes, before);
    assert.deepEqual(app.load(), data);
  }
  assert.equal(app.save(encode('')), 0);
  assert.deepEqual((await launch(other, storage)).load(), encode(''));
  const failed = await launch(language, { write: () => 1, read: () => null });
  assert.equal(failed.save(encode('partial')), -1);
  assert.equal(failed.load(), null);
  console.log(`PASS ${language} → ${other}, ${app.size} bytes, ${app.memory} bytes of linear memory`);
}
