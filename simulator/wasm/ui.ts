// SPDX-License-Identifier: MPL-2.0
// This module adapts text input and the display buffer. All rasterization is in main/ui.c.
type Ui = {
  memory: WebAssembly.Memory;
  ui_input(): number;
  ui_frame(): number;
  ui_notes(text: number, start: number, end: number, flags: number, size: number): void;
};
const encoder = new TextEncoder();
const controls = /[\x00-\x09\x0b-\x1f\x7f-\x9f]/;
export type Edit = {
  text: string;
  saved: string;
  size?: number;
  start?: number;
  end?: number;
  writable?: boolean;
  available?: boolean;
};

export async function createUI(binary: ArrayBuffer) {
  const { instance } = await WebAssembly.instantiate(binary);
  const ui = instance.exports as unknown as Ui;
  const input = new Uint8Array(ui.memory.buffer, ui.ui_input(), 513);
  const pixels = new Uint8Array(ui.memory.buffer, ui.ui_frame(), 240 * 320 / 8);
  // Return a borrowed view, valid until the next render on this instance.
  return ({ text, saved, size = 15, start = text.length, end = text.length, writable = true, available = true }: Edit) => {
    if (text.length > 512 || controls.test(text) || !text.isWellFormed() ||
        !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end ||
        end > text.length || !text.slice(0, start).isWellFormed() || !text.slice(0, end).isWellFormed()) return;
    const bytes = encoder.encode(text);
    if (bytes.length > 512) return;
    const flags = (available ? writable ? 1 : 0 : 4) | (text === saved ? 0 : 2);
    input.set(bytes);
    input[bytes.length] = 0;
    ui.ui_notes(input.byteOffset, encoder.encode(text.slice(0, start)).length,
      encoder.encode(text.slice(0, end)).length, flags, size);
    return pixels;
  };
}
