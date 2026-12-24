// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createPanel, type PanelFrame, type PanelOptions } from './panel.ts';

const binary = Uint8Array.from(readFileSync(new URL('./panel.wasm', import.meta.url))).buffer;
const reference = { width: 240, height: 320, bits: 1, pitchUm: 196 } as const;
const small = { ...reference, width: 3, height: 2, sourceWidth: 3, sourceHeight: 2 };
const frame = Uint8Array.of(0xbf, 0x9f); // 101, 100. Nonzero padding must not leak.
const summary = ({ kind, x, y, width, height, partials }: PanelFrame) => [kind, x, y, width, height, partials];

test('the reference panel retains the exact 1-bit frame and suppresses repeated transfers', async () => {
  const panel = await createPanel(binary, reference);
  assert.deepEqual([panel.ppi, panel.widthMm, panel.heightMm, panel.stride], [130, 47.04, 62.72, 30]);
  const src = Uint8Array.from({ length: 9600 }, (_, i) => (i * 13) & 255);
  const first = panel.present(src);
  assert.deepEqual(first.pixels, src);
  assert.deepEqual(summary(first), ['full', 0, 0, 240, 320, 0]);
  assert.deepEqual(summary(panel.present(src)), ['skip', 0, 0, 0, 0, 0]);
  assert.deepEqual(summary(panel.present(src, true)), ['full', 0, 0, 240, 320, 0]);
  src[9599] ^= 1;
  assert.equal(panel.present(src).kind, 'full');
  assert.deepEqual(panel.point(239, 319), { x: 239, y: 319 });
  assert.equal(panel.point(240, 319), null);
  assert.equal(panel.point(0, -1), null);
  assert.equal(panel.point(0.5, 1), null);
});

test('damage tracks pixel bounds across bytes, a partial budget and forced refresh', async () => {
  const panel = await createPanel(binary, { ...reference, budget: 2 });
  const src = new Uint8Array(9600);
  assert.equal(panel.present(src).kind, 'full');
  src[30 * 4 + 8] = 0x01;
  src[30 * 8 + 1] = 0x20;
  assert.deepEqual(summary(panel.present(src)), ['region', 10, 4, 62, 5, 1]);
  assert.deepEqual(summary(panel.present(src)), ['skip', 0, 0, 0, 0, 1]);
  src[9599] = 1;
  assert.deepEqual(summary(panel.present(src)), ['region', 239, 319, 1, 1, 2]);
  assert.equal(panel.present(src).kind, 'skip');
  src[0] = 0x80;
  assert.deepEqual(summary(panel.present(src)), ['full', 0, 0, 240, 320, 0]);
  src[0] = 0;
  assert.deepEqual(summary(panel.present(src)), ['region', 0, 0, 1, 1, 1]);
  assert.equal(panel.present(src, true).partials, 0);
  src.fill(255);
  assert.equal(panel.present(src).kind, 'full');
});

test('clockwise rotations map pixels and taps through the same coordinates', async () => {
  for (const [rotation, expected, origin] of [
    [0, [0xa0, 0x80], { x: 0, y: 0 }],
    [90, [0xc0, 0x00, 0x40], { x: 0, y: 1 }],
    [180, [0x20, 0xa0], { x: 2, y: 1 }],
    [270, [0x80, 0x00, 0xc0], { x: 2, y: 0 }],
  ] as const) {
    const sideways = rotation % 180 !== 0;
    const width = sideways ? 2 : 3, height = sideways ? 3 : 2;
    const panel = await createPanel(binary, { ...small, width, height, rotation });
    assert.equal(panel.point(0, 0), null);
    const { pixels } = panel.present(frame);
    assert.deepEqual([...pixels], expected);
    assert.deepEqual(panel.point(0, 0), origin);
    for (let x = 0; x < width; x++) for (let y = 0; y < height; y++) {
      const point = panel.point(x, y)!;
      assert.equal((pixels[y] >> (7 - x)) & 1, (frame[point.y] >> (7 - point.x)) & 1);
    }
  }
});

test('fit preserves the source aspect ratio and excludes letterbox taps', async () => {
  const wide = await createPanel(binary, { ...small, width: 10, height: 4, bits: 8 });
  const painted = wide.present(frame).pixels;
  assert.deepEqual([...painted.slice(0, 10)], [0, 0, 255, 255, 0, 0, 255, 255, 0, 0]);
  assert.equal(wide.point(1, 1), null);
  assert.equal(wide.point(8, 1), null);
  assert.deepEqual(wide.point(2, 0), { x: 0, y: 0 });
  assert.deepEqual(wide.point(7, 3), { x: 2, y: 1 });
  const tall = await createPanel(binary, { ...small, width: 4, height: 10, rotation: 90 });
  assert.deepEqual([...tall.present(frame).pixels], [0, 0, 0xf0, 0xf0, 0, 0, 0x30, 0x30, 0, 0]);
  assert.equal(tall.point(0, 1), null);
  assert.deepEqual(tall.point(3, 7), { x: 2, y: 0 });
  const reduced = await createPanel(binary, { ...small, width: 1, height: 1 });
  assert.deepEqual([...reduced.present(frame).pixels], [0]);
  assert.deepEqual(reduced.point(0, 0), { x: 1, y: 1 });
});

test('packed gray and RGB565 encode exactly the supplied two-color palette', async () => {
  for (const [bits, ink, paper, bytes] of [
    [1, 0, 1, [0x40, 0x60]],
    [2, 2, 1, [0x98, 0x94]],
    [4, 12, 7, [0xc7, 0xc0, 0xc7, 0x70]],
    [8, 215, 8, [215, 8, 215, 215, 8, 8]],
    [16, 0xf800, 0x07e0, [248, 0, 7, 224, 248, 0, 248, 0, 7, 224, 7, 224]],
  ] as const) {
    const panel = await createPanel(binary, { ...small, bits, ink, paper, budget: 3 });
    assert.deepEqual([...panel.present(frame).pixels], bytes);
    assert.equal(panel.present(Uint8Array.of(0xa0, 0x80)).kind, 'skip');
    assert.deepEqual(summary(panel.present(Uint8Array.of(0xa0, 0xa0))), ['region', 2, 1, 1, 1, 1]);
  }
});

test('large color targets can grow memory, with bounds checked before buffer use', async () => {
  const panel = await createPanel(binary, { ...reference, width: 640, height: 480, bits: 16, rotation: 90 });
  assert.equal(panel.present(new Uint8Array(9600)).pixels.length, 614400);
  assert.deepEqual(panel.point(639, 479), { x: 239, y: 0 });
  for (const bad of [{ rotation: 45 }, { sourceHeight: 0 }, { width: -1 }, { pitchUm: NaN },
    { bits: 3 }, { ink: 2 }, { paper: 1 }, { budget: -1 }, { height: 1.5 }])
    await assert.rejects(createPanel(binary, { ...reference, ...bad } as PanelOptions), /Invalid panel/);
  await assert.rejects(createPanel(binary, { ...reference, width: 16384, height: 16384, bits: 16 }), /limit/);
  assert.throws(() => panel.present(new Uint8Array(9599)), /frame size/);
});
