// SPDX-License-Identifier: MPL-2.0
import { caretAt, homeRows, launcherRows, layoutFor, loadTextSize, saveTextSize, settingsRows } from '../caret.ts';
import type { CoreState, DisplayAction } from '../wasm/driver.ts';
import { createUI, themes, type Theme, type TimerView } from '../wasm/ui.ts';
import type { LabState } from '../lab.ts';

const surface = document.getElementById('running')!;
const values = document.getElementById('display-values')!;
const themeKey = 'tasc.core.theme';

function applySize(size: number) {
  const layout = layoutFor(size);
  const rows = launcherRows(layout.size);
  const settings = settingsRows(layout.size);
  surface.style.setProperty('--toolbar', Math.max(44, layout.header) / 3.2 + '%');
  surface.style.setProperty('--footer', layout.footer / 3.2 + '%');
  surface.style.setProperty('--button-top', Math.min(266, layout.button) / 3.2 + '%');
  surface.style.setProperty('--menu-top', rows.top / 3.2 + '%');
  surface.style.setProperty('--menu-height', homeRows(layout.size).height / 2.4 + 'cqw');
  surface.style.setProperty('--launcher-height', rows.height / 2.4 + 'cqw');
  surface.style.setProperty('--settings-top', settings.top / 3.2 + '%');
  surface.style.setProperty('--settings-step', settings.step / 2.4 + 'cqw');
  surface.style.setProperty('--body-size', layout.size / 2.4 + 'cqw');
  surface.style.setProperty('--title-size', layout.title / 2.4 + 'cqw');
  surface.style.setProperty('--caption-size', layout.caption / 2.4 + 'cqw');
}

export async function connectDisplay(canvas: HTMLCanvasElement, editor: HTMLTextAreaElement, lab: LabState, storage?: Storage) {
  // Restore the display before waiting for the renderer download.
  let { size, saved: sizeSaved } = loadTextSize(storage);
  let theme: Theme = 'system', themeSaved = !!storage;
  try {
    const stored = storage?.getItem(themeKey);
    theme = themes.find(value => value === stored) ?? 'system';
  } catch { themeSaved = false; }
  document.documentElement.dataset.theme = theme;
  applySize(size);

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
  let timer: TimerView | undefined;
  let pending: number | undefined;
  paint();
  surface.hidden = false;
  function paint() {
    if (lab.latency) {
      pending ??= window.setTimeout(draw, lab.latency);
    } else {
      clearTimeout(pending);
      draw();
    }
  }
  function draw() {
    pending = undefined;
    const display = { theme, saved: sizeSaved && themeSaved };
    if (state.page === 'Settings') {
      const current = 'Text size ' + size + ' px. Theme ' + display.theme + '. ' +
        (display.saved ? 'Auto-save.' : 'Not saved.') + (state.selection ? ' Theme selected.' : ' Text size selected.');
      if (values.textContent !== current) values.textContent = current;
    }
    const pixels = state.page === 'Timer' ? render.timer(timer, size) : state.page === 'Notes' ? render({
      text: editor.value, saved: state.note, available: state.storage, size,
      start: editor.selectionStart, end: editor.selectionEnd,
    }) : render.system(state, size, undefined, display);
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
      (event.clientX - box.left) * 240 / box.width, (event.clientY - box.top) * 320 / box.height, size);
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
    adjust(action: DisplayAction) {
      const next = render.adjust(action, size, theme);
      if (next.size !== size) {
        size = next.size;
        applySize(size);
        sizeSaved = lab.storage === 'ready' && saveTextSize(storage, size);
      } else if (next.theme !== theme) {
        theme = next.theme;
        document.documentElement.dataset.theme = theme;
        try {
          if (lab.storage !== 'ready') throw Error('Storage disabled');
          storage?.setItem(themeKey, theme);
          themeSaved = storage?.getItem(themeKey) === theme;
        } catch { themeSaved = false; }
      }
    },
    update(next: CoreState | undefined, view?: TimerView) {
      timer = view;
      state = next ?? { ...state, page: 'Splash', note: '' };
      paint();
    },
  };
}
