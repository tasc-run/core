// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { trueType } from './truetype.ts';

const sample = new Map([
  [0x2192, { rows: ['..##........', '....##......'], top: 8 }],
  [32, { rows: [], top: 0 }],
  [79, { rows: ['.##########.', '.##......##.', '.##########.'], top: 3 }],
  [80, { rows: ['.##########.', '.##......##.', '.##########.', '.##.........'], top: 4 }],
]);

function sum(bytes: Buffer) {
  let total = 0;
  for (let i = 0; i < bytes.length; i += 4) total = (total + bytes.readUInt32BE(i)) >>> 0;
  return total;
}

test('Terminal exports deterministic TrueType tables, BMP ranges and a 12-pixel advance', () => {
  const file = Buffer.from(trueType(sample));
  assert.deepEqual(file, Buffer.from(trueType(new Map([...sample].reverse()))));
  assert.equal(sum(file), 0xb1b0afba);
  const tables = new Map<string, Buffer>();
  for (let i = 0; i < file.readUInt16BE(4); i++) {
    const row = 12 + i * 16;
    const tag = file.toString('ascii', row, row + 4);
    const offset = file.readUInt32BE(row + 8);
    const size = file.readUInt32BE(row + 12);
    assert.equal(offset % 4, 0);
    const table = Buffer.from(file.subarray(offset, offset + ((size + 3) & ~3)));
    if (tag === 'head') table.writeUInt32BE(0, 8);
    assert.equal(sum(table), file.readUInt32BE(row + 4), tag);
    tables.set(tag, table.subarray(0, size));
  }
  assert.equal(tables.get('head')!.readUInt16BE(18), 17 * 64);
  assert.equal(tables.get('post')!.readUInt32BE(12), 1);
  assert.equal(tables.get('maxp')!.readUInt16BE(4), sample.size + 1);
  const hmtx = tables.get('hmtx')!;
  for (let i = 0; i <= sample.size; i++) assert.equal(hmtx.readUInt16BE(i * 4), 12 * 64);
  const cmap = tables.get('cmap')!.subarray(20);
  assert.equal(cmap.readUInt16BE(0), 4);
  const segments = cmap.readUInt16BE(6) / 2;
  const codes: number[] = [];
  for (let i = 0; i < segments - 1; i++) {
    const first = cmap.readUInt16BE(16 + 2 * (segments + i));
    const last = cmap.readUInt16BE(14 + 2 * i);
    const delta = cmap.readUInt16BE(16 + 2 * (2 * segments + i));
    for (let c = first; c <= last; c++) {
      codes.push(c);
      assert.equal((c + delta) & 0xffff, codes.length);
    }
  }
  assert.deepEqual(codes, [32, 79, 80, 0x2192]);
  const loca = tables.get('loca')!;
  const glyf = tables.get('glyf')!;
  assert.equal(loca.readUInt32BE(4), loca.readUInt32BE(8), 'empty space');
  assert.equal(glyf.readInt16BE(loca.readUInt32BE(8)), 2, 'O has a hole');
  assert.equal(glyf.readInt16BE(loca.readUInt32BE(16)), 2, 'diagonal squares stay distinct');
  assert.equal(loca.readUInt32BE((sample.size + 1) * 4), glyf.length);
});

test('rejects invalid input cells and unsupported code points', () => {
  const valid = { rows: ['.##########.'], top: 1 };
  for (const top of [18, -4, 0.5]) assert.throws(() => trueType(new Map([[65, { ...valid, top }]])));
  for (const rows of [['#'], ['.##########!']]) assert.throws(() => trueType(new Map([[65, { ...valid, rows }]])));
  for (const code of [0xd800, 0xffff, -1, 0x10000]) assert.throws(() => trueType(new Map([[code, valid]])));
});
