// SPDX-License-Identifier: MPL-2.0
// One WebAssembly instance per output. The renderer retains the logical bitmap.
export type PanelOptions = {
  width: number;
  height: number;
  bits: 1 | 2 | 4 | 8 | 16;
  pitchUm: number;
  rotation?: 0 | 90 | 180 | 270;
  sourceWidth?: number;
  sourceHeight?: number;
  budget?: number;
  ink?: number;
  paper?: number;
};

type PanelWasm = {
  memory: WebAssembly.Memory;
  panel_base(): number;
  panel_setup(width: number, height: number, bits: number, pitch: number, rotation: number,
    ink: number, paper: number, budget: number, buffer: number, capacity: number): void;
  panel_draw(length: number, width: number, height: number, force: number): number;
  panel_info(): number;
  panel_density(): number;
  panel_tap(x: number, y: number): number;
};

const updates = ['skip', 'full', 'region'] as const;
const integer = (n: number, min: number, max: number) => Number.isInteger(n) && min <= n && n <= max;

export async function createPanel(binary: ArrayBuffer, options: PanelOptions) {
  const { width, height, bits, pitchUm, rotation = 0, budget = 0, sourceWidth = 240, sourceHeight = 320 } = options;
  if (![width, height, sourceWidth, sourceHeight].every(n => integer(n, 1, 16384)) ||
      ![1, 2, 4, 8, 16].includes(bits) || ![0, 90, 180, 270].includes(rotation) ||
      !integer(pitchUm, 1, 65535) || !integer(budget, 0, 65535)) throw Error('Invalid panel geometry or refresh settings.');
  const mask = (1 << bits) - 1;
  const { ink = mask, paper = 0 } = options;
  if (!integer(ink, 0, mask) || !integer(paper, 0, mask) || ink === paper) throw Error('Invalid panel palette.');
  const { instance } = await WebAssembly.instantiate(binary);
  const api = instance.exports as unknown as PanelWasm;
  const base = api.panel_base();
  const length = Math.ceil(sourceWidth / 8) * sourceHeight;
  const stride = Math.ceil(width * bits / 8);
  const capacity = stride * height;
  const end = base + length + capacity;
  if (end > 32 * 1024 * 1024) throw Error('Panel buffers exceed the browser adapter limit.');
  if (end > api.memory.buffer.byteLength) api.memory.grow(Math.ceil((end - api.memory.buffer.byteLength) / 65536));
  const input = new Uint8Array(api.memory.buffer, base, length);
  const pixels = new Uint8Array(api.memory.buffer, base + length, capacity);
  api.panel_setup(width, height, bits, pitchUm, rotation, ink, paper, budget, pixels.byteOffset, capacity);
  const info = new Uint32Array(api.memory.buffer, api.panel_info(), 5);
  return {
    ppi: api.panel_density(), stride,
    widthMm: width * pitchUm / 1000, heightMm: height * pitchUm / 1000,
    point(x: number, y: number) {
      if (!integer(x, 0, width - 1) || !integer(y, 0, height - 1)) return null;
      const packed = api.panel_tap(x, y) >>> 0;
      return packed === 0xffffffff ? null : { x: packed & 65535, y: packed >>> 16 };
    },
    // The returned view borrows the retained framebuffer. Treat it as read-only.
    present(source: Uint8Array, force = false) {
      if (source.length !== length) throw Error('Unexpected logical frame size.');
      input.set(source);
      const kind = updates[api.panel_draw(length, sourceWidth, sourceHeight, +force)];
      if (!kind) throw Error('Native panel rejected the frame.');
      const [x, y, width, height, partials] = info;
      return { kind, x, y, width, height, partials, pixels };
    },
  };
}

export type Panel = Awaited<ReturnType<typeof createPanel>>;
export type PanelFrame = ReturnType<Panel['present']>;
