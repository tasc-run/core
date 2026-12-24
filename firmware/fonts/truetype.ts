// SPDX-License-Identifier: MPL-2.0
// Reproducible TrueType export of the same pixels as the device, with no host fonts.
import { Buffer } from 'node:buffer';

type Cell = { rows: string[]; top: number };
const unit = 64, em = 17 * unit, advance = 12 * unit;
const ascent = 17 * unit, descent = 4 * unit, gap = 4 * unit;
const version = 0x00010000;

function words(...values: number[]) {
  const b = Buffer.alloc(values.length * 2);
  values.forEach((value, i) => b.writeUInt16BE(value & 0xffff, i * 2));
  return b;
}

function longs(...values: number[]) {
  const b = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => b.writeUInt32BE(value >>> 0, i * 4));
  return b;
}

function padded(data: Buffer) {
  return Buffer.concat([data, Buffer.alloc(-data.length & 3)]);
}

function checksum(data: Buffer) {
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum = (sum + data.readUInt32BE(i)) >>> 0;
  return sum;
}

// Trace each outside boundary clockwise and each counter counterclockwise.
// Adjacent black cells share no edge in the outline, avoiding hairline seams.
function outline({ rows, top }: Cell) {
  if (!Number.isInteger(top) || top > 17 || rows.length - top > 4 ||
      rows.some(row => !/^[.#]{12}$/.test(row))) throw Error('Invalid Terminal glyph');
  const stride = 13;
  const step = [1, stride, -1, -stride];
  const edges = new Set<number>();
  for (const [y, row] of rows.entries()) {
    for (let x = 0; x < row.length; x++) {
      if (row[x] !== '#') continue;
      const p = y * stride + x;
      if (rows[y - 1]?.[x] !== '#') edges.add(4 * p);
      if (row[x + 1] !== '#') edges.add(4 * (p + 1) + 1);
      if (rows[y + 1]?.[x] !== '#') edges.add(4 * (p + stride + 1) + 2);
      if (row[x - 1] !== '#') edges.add(4 * (p + stride) + 3);
    }
  }

  const xs: number[] = [], ys: number[] = [], ends: number[] = [];
  for (const first of edges) {
    let edge = first;
    do {
      edges.delete(edge);
      const dir = edge % 4;
      const p = (edge >> 2) + step[dir];
      // At a diagonal contact, turn right to keep the two corners distinct.
      const next = [1, 0, 3].map(turn => p * 4 + ((dir + turn) % 4))
        .find(e => e === first || edges.has(e));
      if (next === undefined) throw Error('Open Terminal contour');
      if (next % 4 !== dir) {
        xs.push((p % stride) * unit);
        ys.push((top - Math.floor(p / stride)) * unit);
      }
      edge = next;
    } while (edge !== first);
    ends.push(xs.length - 1);
  }
  const bounds = xs.length ? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] : [0, 0, 0, 0];
  const deltas = (positions: number[]) => positions.map((v, i) => v - (positions[i - 1] ?? 0));
  const dx = deltas(xs), dy = deltas(ys);
  // All points are on-curve. Omit zero deltas using the X/Y SAME bits.
  const flags = Buffer.from(dx.map((v, i) => 1 | (v ? 0 : 16) | (dy[i] ? 0 : 32)));
  const data = xs.length ? padded(Buffer.concat([
    words(ends.length, ...bounds, ...ends, 0), flags, words(...dx.filter(Boolean)), words(...dy.filter(Boolean)),
  ])) : Buffer.alloc(0);
  return { data, bounds, points: xs.length, contours: ends.length };
}

// Format 4 maps sorted, consecutive BMP characters by a constant glyph ID delta.
function characterMap(codes: number[]) {
  const starts: number[] = [], ends: number[] = [], deltas: number[] = [];
  codes.forEach((code, i) => {
    if (code !== codes[i - 1] + 1) {
      starts.push(code);
      deltas.push(i + 1 - code);
    }
    ends[starts.length - 1] = code;
  });
  starts.push(0xffff);
  ends.push(0xffff);
  deltas.push(1);
  const count = starts.length, exponent = Math.floor(Math.log2(count)), range = 2 << exponent;
  const subtable = words(4, 16 + 8 * count, 0, 2 * count, range, exponent, 2 * count - range,
    ...ends, 0, ...starts, ...deltas, ...Array(count).fill(0));
  return Buffer.concat([words(0, 2, 0, 3), longs(20), words(3, 1), longs(20), subtable]);
}

function names() {
  const family = 'Tasc Terminal';
  const values = new Map([
    [0, 'Copyright 2026 Tasc'], [1, family], [2, 'Regular'], [3, '1.000;TASC;TascTerminal-Regular'],
    [4, family + ' Regular'], [5, 'Version 1.000'], [6, 'TascTerminal-Regular'], [8, 'Tasc'],
    [11, 'https://tasc.run'], [13, 'Tasc visual identity. All rights reserved.'],
    [14, 'https://github.com/tasc-run/.github/blob/main/BRAND.md'],
  ]);
  let offset = 0;
  const records = [words(0, values.size, 6 + 12 * values.size)];
  const strings: Buffer[] = [];
  for (const [id, text] of values) {
    const bytes = Buffer.from(text, 'utf16le').swap16();
    records.push(words(3, 1, 0x0409, id, bytes.length, offset));
    strings.push(bytes);
    offset += bytes.length;
  }
  return Buffer.concat([...records, ...strings]);
}

export function trueType(glyphs: Map<number, Cell>): Uint8Array {
  const codes = [...glyphs.keys()].sort((a, b) => a - b);
  if (!codes.length || codes.some(c => !Number.isInteger(c) || c < 0 || c > 0xfffe ||
      (c >= 0xd800 && c <= 0xdfff))) throw Error('Expected BMP characters');
  const missing = { top: 13, rows: ['.##########.', ...Array(11).fill('.#........#.'), '.##########.'] };
  const shapes = [outline(missing), ...codes.map(c => outline(glyphs.get(c)!))];
  const max = (get: (shape: typeof shapes[number]) => number) => Math.max(...shapes.map(get));
  const offsets = [0];
  for (const shape of shapes) offsets.push(offsets.at(-1)! + shape.data.length);
  const bounds = [-max(s => -s.bounds[0]), -max(s => -s.bounds[1]), max(s => s.bounds[2]), max(s => s.bounds[3])];
  // Fixed release date (2026-12-24 UTC) in the TrueType epoch, independent of build time.
  const date = (Date.UTC(2026, 11, 24) - Date.UTC(1904, 0, 1)) / 1000;
  const unicode = [0, 0, 0, 0];
  for (const [lo, hi, bit] of [[0, 127, 0], [128, 255, 1], [256, 383, 2],
    [0x2000, 0x206f, 31], [0x20a0, 0x20cf, 33], [0x2190, 0x21ff, 37], [0x25a0, 0x25ff, 45]]) {
    if (codes.some(c => c >= lo && c <= hi)) unicode[bit >> 5] |= 1 << (bit % 32);
  }
  const tables = {
    'OS/2': Buffer.concat([
      words(4, advance, 400, 5, 0, 640, 640, 0, 128, 640, 640, 0, 448, unit, 5 * unit, 0),
      Buffer.from([2, 11, 5, 9, 0, 0, 0, 0, 0, 0]), longs(...unicode), Buffer.from('TASC'),
      words(0xc0, codes[0], codes.at(-1)!, ascent, -descent, gap, ascent, descent),
      longs(1, 0), words(10 * unit, 13 * unit, 0, 32, 1),
    ]),
    cmap: characterMap(codes),
    glyf: Buffer.concat(shapes.map(s => s.data)),
    head: Buffer.concat([longs(version, version, 0, 0x5f0f3cf5), words(3, em),
      longs(0, date, 0, date), words(...bounds, 0, 8, 2, 1, 0)]),
    hhea: Buffer.concat([longs(version), words(ascent, -descent, gap, advance, bounds[0],
      advance - bounds[2], bounds[2], 1, 0, 0, 0, 0, 0, 0, 0, shapes.length)]),
    hmtx: Buffer.concat(shapes.map(s => words(advance, s.bounds[0]))),
    loca: longs(...offsets),
    maxp: Buffer.concat([longs(version), words(shapes.length, max(s => s.points), max(s => s.contours),
      0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0)]),
    name: names(),
    post: Buffer.concat([longs(0x00030000, 0), words(-2 * unit, unit), longs(1, 0, 0, 0, 0)]),
  };
  const count = Object.keys(tables).length;
  const exponent = Math.floor(Math.log2(count)), range = 16 << exponent;
  let offset = 12 + count * 16;
  const directory = [longs(version), words(count, range, exponent, 16 * count - range)];
  const payload: Buffer[] = [];
  let head = 0;
  for (const [tag, data] of Object.entries(tables)) {
    if (tag === 'head') head = offset;
    const bytes = padded(data);
    directory.push(Buffer.from(tag), longs(checksum(bytes), offset, data.length));
    payload.push(bytes);
    offset += bytes.length;
  }
  const file = Buffer.concat([...directory, ...payload]);
  file.writeUInt32BE((0xb1b0afba - checksum(file)) >>> 0, head + 8);
  return file;
}
