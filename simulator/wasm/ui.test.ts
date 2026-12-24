// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { caretAt, launcherRows, layoutFor, layouts, settingsRows } from '../caret.ts';
import { optical } from '../../firmware/fonts/optical.ts';
import { drawings } from '../../firmware/fonts/terminal.ts';
import { trueType } from '../../firmware/fonts/truetype.ts';
import { createUI } from './ui.ts';

const read = (file: string) => readFileSync(new URL(file, import.meta.url));
const binary = Uint8Array.from(read('./ui.wasm')).buffer;
const render = await createUI(binary);
const ink = (frame: Uint8Array, x: number, y: number) => !!(frame[30 * y + (x >> 3)] & (128 >> (x & 7)));

test('the 1-bit panel renderer is freestanding and its font data matches touch metrics', () => {
  const wasm = new WebAssembly.Module(binary);
  assert.deepEqual(WebAssembly.Module.imports(wasm), []);
  assert.ok(read('../TascTerminal-Regular.ttf').equals(trueType(drawings)));
  for (const [letter, height] of [['x', 10], ['H', 13]] as const) {
    const frame = render({ saved: letter, text: letter, size: 17, writable: false })!;
    assert.equal(frame.length, 9600);
    const rows = new Set<number>();
    for (let y = 52; y < 75; y++)
      for (let x = 10; x < 36; x++) if (ink(frame, x, y)) rows.add(y);
    assert.equal(rows.size, height, letter);
  }
});

test('Notes scales the title, status and controls with the text on the native panel', () => {
  const letter = (char: string, size: number) => optical(char, drawings.get(char.charCodeAt(0))!,
    size === 21 ? 15 : layoutFor(size).advance, size).rows.map(s => s.replaceAll('.', '0').replaceAll('#', '1'));
  for (const { size, header, top, pitch, footer, button, advance, title, caption } of layouts) {
    const frame = render({ text: 'Save', saved: 'Save', size, writable: false })!;
    // Compare the actual ink without the padding around labels or the button outline.
    const rows = (x: number, y: number, width: number, height: number) =>
      Array.from({ length: height }, (_, i) =>
        Array.from({ length: width }, (_, j) => +ink(frame, x + j, y + i)).join('')
      ).filter(row => row.includes('1'));
    for (const y of [header - 1, footer, button, 309]) assert.ok(ink(frame, 77, y), size + 'px at ' + y);
    const body = rows(12, top, advance * 4, pitch);
    assert.deepEqual(rows(77 - advance * 2, button + 2, advance * 4, 306 - button), body);
    const n = letter('N', title), r = letter('R', caption);
    assert.deepEqual(rows(Math.floor((240 - n[0].length * 5) / 2), 0, n[0].length, header - 1), n);
    assert.deepEqual(rows(12, footer + 1, r[0].length, button - footer - 1), r);
  }
});

test('confusable letters and numbers retain distinct bitmaps at every size', () => {
  for (const { size, top, pitch, advance } of layouts) {
    const glyph = (text: string) => {
      const frame = render({ text, saved: text, writable: false, size })!;
      return Array.from({ length: pitch * advance }, (_, i) =>
        +ink(frame, 12 + i % advance, top + Math.floor(i / advance))).join('');
    };
    for (const chars of ['1Il', '0O', 'bdpq', '689', 'eéè']) {
      assert.equal(new Set([...chars].map(glyph)).size, chars.length, chars + ' at ' + size);
    }
  }
});

test('Home focus, hit regions and system bars follow the same scale on every page', () => {
  const state = { identity: 1, selection: 0, storage: true, note: '' } as const;
  for (const { size, header } of layouts) {
    const { top, height, step } = launcherRows(size);
    for (const selection of [0, 1, 2, 3, 4] as const) {
      const home = render.system({ ...state, page: 'Home', selection }, size);
      for (let y = 0; y < 320; y++) {
        const start = top + selection * step;
        const selected = y >= start && y < start + height;
        assert.equal(ink(home, 12, y), selected || y === header - 1 || y === 320 - header);
      }
    }
    const about = render.system({ ...state, page: 'About' }, size).slice();
    const status = render.system({ ...state, page: 'Status' }, size).slice();
    assert.ok(!Buffer.from(about).equals(status));
    const settings = render.system({ ...state, page: 'Settings' }, size).slice();
    const rows = settingsRows(size);
    for (const selection of [0, 1] as const) {
      const screen = render.system({ ...state, page: 'Settings', selection }, size);
      for (const row of [0, 1]) for (let y = 0; y < rows.height; y++) {
        assert.equal(ink(screen, 17, rows.top + row * rows.step + y),
          row === selection || y === 0 || y === rows.height - 1);
      }
    }
    const notes = render({ saved: '', text: '', size })!;
    for (const page of [about, status, settings]) {
      // The toolbar icons must match Notes, independently of the title.
      for (let y = 0; y < header; y++) for (const x of [0, 192]) {
        const offset = y * 30 + x / 8;
        assert.deepEqual(page.subarray(offset, offset + 6), notes.subarray(offset, offset + 6));
      }
      assert.ok(ink(page, 110, 320 - header));
    }
    const browser = { ...state, page: 'Status' } as const;
    for (const change of [{ storage: false }, { identity: 2 }])
      assert.ok(!Buffer.from(status).equals(render.system({ ...browser, ...change }, size)));
    assert.ok(!Buffer.from(status).equals(render.system(browser, size, { detail: '98765 B', target: 'esp32s3' })));
  }
});

test('Settings cycles both ways and reports unconfirmed storage on screen', () => {
  const state = { identity: 1, page: 'Settings', selection: 0, storage: false, note: '' } as const;
  for (const [i, { size }] of layouts.entries()) {
    assert.equal(render.adjust(9, size, 'system').size, layouts.at(i - 1)!.size);
    assert.equal(render.adjust(10, size, 'dark').size, layouts[(i + 1) % layouts.length].size);
  }
  assert.deepEqual(render.adjust(11, 15, 'system'), { size: 15, theme: 'dark' });
  assert.deepEqual(render.adjust(12, 12, 'dark'), { size: 12, theme: 'system' });
  const frames = new Set<string>();
  for (const theme of ['system', 'light', 'dark'] as const) for (const saved of [true, false])
    frames.add(Buffer.from(render.system(state, 15, undefined, { theme, saved })).toString('hex'));
  assert.equal(frames.size, 6);
});

test('native edits, selections, access state and Italian glyphs change the bitmap', () => {
  const saved = 'Caffè';
  const base = render({ saved, text: saved })!.slice();
  for (const edit of [{ text: 'CAFFÈ' }, { text: 'Caffé' }, { text: 'Caffè', saved: '' },
    { text: saved, start: 0, end: 5 }, { text: saved, writable: false }, { text: saved, available: false }]) {
    assert.ok(!Buffer.from(base).equals(render({ saved, ...edit })!));
  }
  assert.ok(render({ text: 'è'.repeat(256), saved }));
  for (const text of ['è'.repeat(256) + 'x', '\ud800', 'a\0b', '\r']) assert.equal(render({ text, saved }), undefined);
  assert.equal(render({ text: '🌍', saved, start: 1 }), undefined);
  assert.equal(render({ text: 'abc', saved, start: 2, end: 1 }), undefined);
});

test('touch lands on the native caret through word wrapping, newlines and scrolling', () => {
  const text = 'Caffè e tè\nMilano → Torino\n' + 'iiΔ🌍 WW '.repeat(20) + '\n';
  for (const size of [12, 14, 15, 17]) for (let i = 0; i <= text.length; i++) {
    if (!text.slice(0, i).isWellFormed()) continue;
    const frame = render({ text, size, saved: text, start: i, end: i })!;
    // Find the caret by comparing the read-only bitmap inside the text area.
    const copy = frame.slice();
    const noCaret = render({ text, size, saved: text, start: i, end: i, writable: false })!;
    let found = false;
    for (let y = layoutFor(size).top; y < layoutFor(size).footer && !found; y++) {
      for (let x = 10; x <= 228; x++) if (ink(copy, x, y) && !ink(noCaret, x, y)) {
        assert.equal(caretAt(text, i, x + 1, y, size), i, 'touch offset ' + i);
        found = true;
        break;
      }
    }
    assert.ok(found, 'caret at ' + i);
  }
});

test('Timer renders distinct native states at every system text size', () => {
  for (const { size } of layouts) {
    const paused = { remaining: 5, duration: 60, running: false, writable: false, error: false };
    const frames = new Set<string>();
    for (const view of [undefined, paused, { ...paused, running: true }, { ...paused, writable: true },
      { ...paused, error: true }, { ...paused, remaining: 0 }]) {
      const frame = Buffer.from(render.timer(view, size));
      assert.equal(frame.length, 9600);
      frames.add(frame.toString('hex'));
    }
    assert.equal(frames.size, 6);
  }
});
