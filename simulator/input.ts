// SPDX-License-Identifier: MPL-2.0
// Adapters emit semantic actions. Focus, navigation and writes remain Core decisions.
import { layoutFor, powerRows, settingsRows } from './caret.ts';

export type Direction = 'up' | 'down' | 'left' | 'right';
export type Navigation = Direction | 'open' | 'home' | 'back' | 'wake';
export type InputEvent =
  | { source: 'button'; action: Navigation }
  | { source: 'keyboard'; key: string }
  | { source: 'trackball'; x: number; y: number; pressed?: boolean };

export function navigate(page: string, input: InputEvent): Navigation | undefined {
  let action: Navigation | undefined;
  if (input.source === 'button') action = input.action;
  if (input.source === 'keyboard') {
    const keys: Record<string, Navigation> = {
      ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'open', Escape: 'back',
    };
    if (Object.hasOwn(keys, input.key)) action = keys[input.key];
  }
  if (input.source === 'trackball') {
    if (input.pressed) action = 'open';
    else if (Math.abs(input.x) > Math.abs(input.y)) action = input.x < 0 ? 'left' : 'right';
    else if (input.y) action = input.y < 0 ? 'up' : 'down';
  }
  if (!action) return;
  if (page === 'Sleep') return 'wake';
  if (action === 'back' || action === 'home') return action;
  if (!['Home', 'Settings', 'Power', 'Device', 'Finder', 'Timer', 'Calendar', 'Clock'].includes(page)) return;
  if (page === 'Home' && (action === 'left' || action === 'right')) {
    if (input.source === 'trackball') return action === 'left' ? 'up' : 'down';
    return;
  }
  return action;
}

// Native settings hit targets in logical pixels, after the panel transform.
export function settingsHit(page: string, size: number, x: number, y: number) {
  if (x < 0 || y < 0 || x >= 240 || y >= 320) return;
  if (page === 'Sleep') return 'wake';
  const layout = layoutFor(size);
  if (y < Math.max(44, layout.header)) return x < 48 ? 'back' : x >= 192 ? 'home' : undefined;
  if (x < 12 || x >= 228) return;
  if (page === 'Finder') {
    if (y >= 216 && y < 256) return 'find-mesh';
    if (y < layout.button || y >= 310) return;
    return x < 116 ? 'find-first' : x >= 124 ? 'find-second' : undefined;
  }
  if (page === 'Device') return y >= layout.button && y < 310 ? x < 120 ? 'left' : 'right' : undefined;
  if (page !== 'Settings' && page !== 'Power') return;
  const { top, height, step } = page === 'Power' ? powerRows(size) : settingsRows(size);
  if (y < top || (y - top) % step >= height) return;
  const row = Math.floor((y - top) / step);
  if (page === 'Power') return ['saver-toggle', 'sensors-toggle', 'sleep'][row];
  if (row > 1) return ['device', 'power', 'clock', 'preferences', 'finder'][row - 2];
  return (row === 0 ? 'text' : 'theme') + (x < 120 ? '-prev' : '-next');
}

export function clockHit(x: number, y: number): string | undefined {
  if (x < 0 || x >= 240 || y < 60 || y >= 311) return;
  if (y < 100) return 'clk-source';
  if (y < 140) return x < 120 ? 'clk-minus' : 'clk-plus';
  if (y < 180) return 'clk-date';
  if (y < 220) return 'clk-time';
  if (y >= 258) return ['clk-cancel', 'clk-bk', 'clk-save'][Math.floor(x / 80)];
}

// The browser and QEMU monitor share the native Calendar's two rows.
export function calendarHit(x: number, y: number, mode: number): string | undefined {
  if (x < 0 || x >= 240 || y < 240 || y >= 316) return;
  const col = Math.floor(x / 80);
  if (mode === 0) return (y < 278 ? ['cal-prev', 'cal-new', 'cal-next'] : ['cal-edit', 'cal-del', 'cal-ack'])[col];
  if (y >= 278) return ['cal-prev', 'cal-ok', 'cal-cancel'][col];
  if (mode === 4) return col === 0 ? 'cal-dec' : col === 2 ? 'cal-inc' : undefined;
  if (mode >= 1 && mode <= 3 && col === 0) return 'cal-bk';
}

// The lab emulates optional accessories, independent of the built-in keyboard.
export function attachController(target: HTMLElement, dispatch: (event: InputEvent) => void) {
  const panel = document.createElement('div');
  panel.id = 'controller';
  panel.innerHTML = '<div data-pad><button>Up</button><button>Down</button><button>Open</button><button>Back</button></div>' +
    '<div data-ball><button data-motion>Swipe to roll · Tap to open</button><button>Back</button><button>Home</button></div>';
  target.after(panel);
  const ball = panel.querySelector<HTMLElement>('[data-ball]')!;
  const pad = panel.querySelector<HTMLElement>('[data-pad]')!;
  const area = ball.querySelector<HTMLButtonElement>('[data-motion]')!;
  for (const button of panel.querySelectorAll<HTMLButtonElement>('button:not([data-motion])')) {
    const action = button.textContent!.toLowerCase() as Navigation;
    button.onclick = () => dispatch({ source: 'button', action });
  }
  let x = 0, y = 0;
  let rolled = false;
  area.onpointerdown = event => {
    x = event.clientX;
    y = event.clientY;
    rolled = false;
    area.setPointerCapture(event.pointerId);
  };
  area.onpointermove = event => {
    if (!area.hasPointerCapture(event.pointerId)) return;
    if (Math.hypot(event.clientX - x, event.clientY - y) < 22) return;
    rolled = true;
    dispatch({ source: 'trackball', x: event.clientX - x, y: event.clientY - y });
    x = event.clientX;
    y = event.clientY;
  };
  area.onclick = event => {
    if (!rolled || !event.detail) dispatch({ source: 'trackball', x: 0, y: 0, pressed: true });
    rolled = false;
  };
  return (controller: 'none' | 'buttons' | 'trackball') => {
    panel.hidden = controller === 'none';
    pad.hidden = controller !== 'buttons';
    ball.hidden = controller !== 'trackball';
  };
}
