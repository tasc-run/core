// SPDX-License-Identifier: MPL-2.0
import { caretAt, layoutFor } from '../caret.ts';
import { createUI } from '../wasm/ui.ts';

export async function connectDisplay(canvas: HTMLCanvasElement, editor: HTMLTextAreaElement) {
  const response = await fetch(new URL('../wasm/ui.wasm', import.meta.url));
  if (!response.ok) throw Error('Could not load the native display.');
  const render = await createUI(await response.arrayBuffer());
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(240, 320);
  const surface = document.getElementById('running')!;
  const color = (token: string) => {
    const hex = getComputedStyle(surface).getPropertyValue(token).trim();
    return [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16)).concat(255);
  };
  const textSize = document.getElementById('text-size') as HTMLSelectElement;
  textSize.addEventListener('change', paint);
  let saved = '';
  let available = true;
  let active = false;
  function paint() {
    if (!active) return;
    const layout = layoutFor(Number(textSize.value));
    surface.style.setProperty('--toolbar', Math.max(44, layout.header) / 3.2 + '%');
    surface.style.setProperty('--footer', layout.footer / 3.2 + '%');
    surface.style.setProperty('--button-top', Math.min(266, layout.button) / 3.2 + '%');
    const pixels = render({ text: editor.value, saved, available, size: Number(textSize.value),
      start: editor.selectionStart, end: editor.selectionEnd });
    // When the draft exceeds the device format, keep every character editable
    // and show the validation message instead of truncating the user's text.
    surface.classList.toggle('raster', !!pixels);
    if (!pixels) return;
    const ink = color('--ink'), paper = color('--paper');
    let offset = 0;
    for (const byte of pixels) {
      for (let mask = 128; mask; mask >>= 1) {
        image.data.set(byte & mask ? ink : paper, offset);
        offset += 4;
      }
    }
    ctx.putImageData(image, 0, 0);
  }

  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paint);
  editor.addEventListener('selectionchange', paint);
  let anchor = 0;
  let viewportEnd = 0;
  function position(event: PointerEvent) {
    const box = canvas.getBoundingClientRect();
    return caretAt(editor.value, viewportEnd,
      (event.clientX - box.left) * 240 / box.width, (event.clientY - box.top) * 320 / box.height, Number(textSize.value));
  }
  editor.addEventListener('pointerdown', event => {
    if (!surface.classList.contains('raster') || event.button !== 0) return;
    event.preventDefault();
    editor.focus({ preventScroll: true });
    viewportEnd = editor.selectionEnd;
    anchor = position(event);
    editor.setSelectionRange(anchor, anchor);
    editor.setPointerCapture(event.pointerId);
    paint();
  });
  editor.addEventListener('pointermove', event => {
    if (!editor.hasPointerCapture(event.pointerId)) return;
    const head = position(event);
    editor.setSelectionRange(Math.min(anchor, head), Math.max(anchor, head), head < anchor ? 'backward' : 'forward');
    paint();
  });
  return {
    paint,
    update(note: string | undefined, storage: boolean) {
      active = note !== undefined;
      saved = note ?? '';
      available = storage;
      if (active) paint();
      else surface.classList.remove('raster');
    },
  };
}
