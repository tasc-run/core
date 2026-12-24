// SPDX-License-Identifier: MPL-2.0
import { bindTextSize, caretAt, homeRows } from '../caret.ts';
import type { CoreState } from '../wasm/driver.ts';
import { createUI } from '../wasm/ui.ts';

const textSize = document.getElementById('text-size') as HTMLSelectElement;
const surface = document.getElementById('running')!;

export function bindDisplaySize(refresh: () => void) {
  // Restore and bind the preference before waiting for the renderer download.
  bindTextSize(textSize, layout => {
    const rows = homeRows(layout.size);
    surface.style.setProperty('--toolbar', Math.max(44, layout.header) / 3.2 + '%');
    surface.style.setProperty('--footer', layout.footer / 3.2 + '%');
    surface.style.setProperty('--button-top', Math.min(266, layout.button) / 3.2 + '%');
    surface.style.setProperty('--menu-top', rows.top / 3.2 + '%');
    surface.style.setProperty('--menu-height', rows.height / 2.4 + 'cqw');
    surface.style.setProperty('--body-size', layout.size / 2.4 + 'cqw');
    surface.style.setProperty('--title-size', layout.title / 2.4 + 'cqw');
    surface.style.setProperty('--caption-size', layout.caption / 2.4 + 'cqw');
    refresh();
  });
  textSize.disabled = false;
}

export async function connectDisplay(canvas: HTMLCanvasElement, editor: HTMLTextAreaElement) {
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(240, 320);
  const color = (token: string) => {
    const hex = getComputedStyle(surface).getPropertyValue(token).trim();
    return [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16)).concat(255);
  };
  let state: CoreState = { page: 'Splash', selection: 0, note: '', storage: false, identity: 0 };
  const response = await fetch(new URL('../wasm/ui.wasm', import.meta.url));
  if (!response.ok) throw Error('Could not load the native display.');
  const render = await createUI(await response.arrayBuffer());
  paint();
  surface.hidden = false;
  function paint() {
    const size = Number(textSize.value);
    const pixels = state.page === 'Notes' ? render({
      text: editor.value, saved: state.note, available: state.storage, size,
      start: editor.selectionStart, end: editor.selectionEnd,
    }) : render.system(state, size);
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
    if (state.page !== 'Notes' || !surface.classList.contains('raster') || event.button !== 0) return;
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
    update(next: CoreState | undefined) {
      state = next ?? { ...state, page: 'Splash', note: '' };
      paint();
    },
  };
}
