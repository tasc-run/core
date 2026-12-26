// SPDX-License-Identifier: MPL-2.0
import { caretAt, homeRows, launcherRows, layoutFor, loadTextSize, powerRows, saveTextSize, settingsRows } from '../caret.ts';
import type { CoreState, DisplayAction } from '../wasm/driver.ts';
import { createUI, themes, type Theme, type TimerView } from '../wasm/ui.ts';
import type { LabState } from '../lab.ts';
import { board } from '../../firmware/drivers/device.ts';
import { createPanel } from '../wasm/panel.ts';
import type { WidgetApp } from './widgets.ts';
import { unknownBattery } from './power.ts';
import type { OrganizerView } from './organizer.ts';
import type { ClockView } from './clock.ts';

type Hardware = { supported: number; ready: number; enabled: number; flags: number; finder?: { state: number; blocked: boolean; mesh?: boolean } };

const surface = document.getElementById('running')!;
const values = document.getElementById('display-values')!;
const themeKey = 'tasc.core.theme';

function applySize(size: number) {
  const layout = layoutFor(size);
  const rows = launcherRows(layout.size);
  const settings = settingsRows(layout.size);
  surface.style.setProperty('--widget-top', (layout.header + 52) / 3.2 + '%');
  surface.style.setProperty('--toolbar', Math.max(44, layout.header) / 3.2 + '%');
  surface.style.setProperty('--footer', layout.footer / 3.2 + '%');
  surface.style.setProperty('--button-top', Math.min(266, layout.button) / 3.2 + '%');
  surface.style.setProperty('--menu-top', rows.top / 3.2 + '%');
  surface.style.setProperty('--menu-height', homeRows(layout.size).height / 2.4 + 'cqw');
  surface.style.setProperty('--launcher-height', rows.height / 2.4 + 'cqw');
  surface.style.setProperty('--power-top', powerRows(layout.size).top / 3.2 + '%');
  surface.style.setProperty('--device-actions', layout.button / 3.2 + '%');
  surface.style.setProperty('--settings-top', settings.top / 3.2 + '%');
  surface.style.setProperty('--settings-row', settings.height / 2.4 + 'cqw');
  surface.style.setProperty('--settings-gap', (settings.step - settings.height) / 2.4 + 'cqw');
  surface.style.setProperty('--settings-step', homeRows(size).step / 2.4 + 'cqw');
  surface.style.setProperty('--body-size', layout.size / 2.4 + 'cqw');
  surface.style.setProperty('--title-size', layout.title / 2.4 + 'cqw');
  surface.style.setProperty('--caption-size', layout.caption / 2.4 + 'cqw');
}

type DisplayStore = Pick<Storage, 'getItem' | 'setItem'>;
export async function connectDisplay(canvas: HTMLCanvasElement, editor: HTMLTextAreaElement, lab: LabState, storage?: DisplayStore) {
  // Restore the display before waiting for the renderer download.
  let size: number, sizeSaved: boolean, theme: Theme, themeSaved: boolean;
  function bind(next?: DisplayStore) {
    storage = next;
    ({ size, saved: sizeSaved } = loadTextSize(storage));
    themeSaved = !!storage;
    theme = 'system';
    try {
      const stored = storage?.getItem(themeKey);
      theme = themes.find(value => value === stored) ?? 'system';
    } catch { themeSaved = false; }
    document.documentElement.dataset.theme = theme;
    applySize(size);
  }
  bind(storage);

  const ctx = canvas.getContext('2d')!;
  const { width, height, bits, pitch } = board.display;
  const image = ctx.createImageData(width, height);
  const panelResponse = await fetch(new URL('../wasm/panel.wasm', import.meta.url));
  if (!panelResponse.ok) throw Error('Could not load the panel adapter.');
  const binary = await panelResponse.arrayBuffer();
  const options = { width, height, bits, pitchUm: Math.round(pitch * 1000) };
  const full = await createPanel(binary, options);
  const partial = await createPanel(binary, { ...options, budget: 5 });
  let hardware: Hardware = { supported: 0, ready: 0, enabled: 0, flags: 0 };
  let force = true, lastPalette = '';
  const refresh = document.getElementById('panel-update')!;
  const frameMode = document.getElementById('frame-mode')!;
  const color = (token: string) => {
    const hex = getComputedStyle(surface).getPropertyValue(token).trim();
    return [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16)).concat(255);
  };
  let state: CoreState = { page: 'Splash', selection: 0, note: '', storage: false, identity: 0 };
  const response = await fetch(new URL('../wasm/ui.wasm', import.meta.url));
  if (!response.ok) throw Error('Could not load the native display.');
  const render = await createUI(await response.arrayBuffer());
  let timer: TimerView | undefined;
  let widget: { app: WidgetApp; focus: number } | undefined;
  let calendar: OrganizerView | undefined;
  let clock: ClockView | undefined;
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
    render.language(!!calendar?.it);
    const display = { theme, saved: sizeSaved && themeSaved };
    if (state.page === 'Settings') {
      const current = 'Text size ' + size + ' px. Theme ' + display.theme + '. ' +
        (display.saved ? 'Auto-save.' : 'Not saved.') + ' ' + ['Text size', 'Theme', 'Device', 'Power', 'Date & time', 'Preferences', 'Find my device'][state.selection] + ' selected.';
      if (values.textContent !== current) values.textContent = current;
    }
    const view = state.page === 'Timer' && widget ? widget.app.view() : undefined;
    const pixels = widget && view ? render.widgets(widget.app.descriptor, view.value, view.caption, widget.focus, size)
      : calendar && state.page === 'Calendar' ? render.sheet(calendar.lines, size)
      : clock && state.page === 'Clock' ? render.clock(clock.stamp, clock.zone, clock.hint, clock.mode, clock.automatic, size)
      : widget && state.page === 'Home' ? render.launcher(state.selection, size, widget.app.title)
      : state.page === 'Device' ? render.device(state.selection, size, hardware.supported, hardware.ready, hardware.enabled)
      : state.page === 'Finder' ? render.finder(state.selection, size, hardware.finder?.state ?? 0, hardware.finder?.blocked ?? true, hardware.finder?.mesh)
      : state.page === 'Power' ? render.power(state.selection, size, hardware.flags, lab.battery ?? unknownBattery)
      : state.page === 'Sleep' ? render.sleep(size)
      : state.page === 'Timer' ? render.timer(timer, size) : state.page === 'Notes' ? render({
      text: editor.value, saved: state.note, available: state.storage, size,
      start: editor.selectionStart, end: editor.selectionEnd,
    }) : render.system(state, size, undefined, display);
    // When the draft exceeds the device format, keep every character editable
    // and show the validation message instead of truncating the user's text.
    surface.classList.toggle('raster', !!pixels);
    if (!pixels) return;
    if (calendar?.reminder) {
      if (['Home', 'Status', 'About', 'Device'].includes(state.page))
        render.reminder(calendar.reminder.title, calendar.reminder.stamp, size);
      else if (['Timer', 'Notes', 'Settings', 'Power', 'Clock'].includes(state.page) ||
               (state.page === 'Calendar' && calendar.page !== 3)) render.pending(size);
    }
    const ink = color('--ink'), paper = color('--paper');
    const palette = [ink, paper, lab.partial].join('/');
    const panel = lab.partial ? partial : full;
    const frame = panel.present(pixels, force || palette !== lastPalette);
    force = false;
    lastPalette = palette;
    frameMode.textContent = lab.partial ? 'simulated partial updates' : 'full frames';
    if (frame.kind === 'skip') return;
    refresh.textContent = frame.kind === 'full' ? 'Last update · Full frame' :
      'Last update · ' + frame.width + ' × ' + frame.height + ' px · ' + frame.partials + ' of 5 partial updates';
    let offset = 0;
    for (const byte of frame.pixels) {
      for (let mask = 128; mask; mask >>= 1) {
        image.data.set(byte & mask ? ink : paper, offset);
        offset += 4;
      }
    }
    ctx.putImageData(image, 0, 0, frame.x, frame.y, frame.width, frame.height);
  }

  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paint);
  editor.addEventListener('selectionchange', paint);
  let anchor = 0;
  let viewportEnd = 0;
  function position(event: PointerEvent) {
    const box = canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(width - 1, Math.floor((event.clientX - box.left) * width / box.width)));
    const y = Math.max(0, Math.min(height - 1, Math.floor((event.clientY - box.top) * height / box.height)));
    const point = (lab.partial ? partial : full).point(x, y);
    return point ? caretAt(editor.value, viewportEnd, point.x, point.y, size) : editor.selectionEnd;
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
    bind,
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
    update(next: CoreState | undefined, view: TimerView | undefined, services: Hardware, active?: typeof widget, agenda?: OrganizerView, time?: ClockView) {
      hardware = services;
      force ||= state.page === 'Sleep' && next?.page !== 'Sleep';
      widget = active;
      calendar = agenda;
      clock = time;
      timer = view;
      state = next ?? { ...state, page: 'Splash', note: '' };
      paint();
    },
  };
}
