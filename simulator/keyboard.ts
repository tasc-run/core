// SPDX-License-Identifier: MPL-2.0
// Key positions follow the T-Deck Pro keycaps. Layers and shortcuts are browser behavior.
export const rows = [
  [...'QWERTYUIOP'],
  [...'ASDFGHJKL', 'Backspace'],
  ['Alt', ...'ZXCVBNM$', 'Enter'],
  ['Shift', '0', 'Space', 'Sym', 'Shift'],
];
const letters = 'QWERTYUIOPASDFGHJKLZXCVBNM';
const alt = [..."#123()_-+@*456/:;'\"789?!,."];
const symbols = [...'~`=^[]{}<>%&|\\€£°…“”àèéìòù'];
type Layer = 'Shift' | 'Alt' | 'Sym' | null;
const glyphs = new Map([['Enter', '↵'], ['Backspace', '⌫'], ['Shift', '⇧'], ['Space', '␣']]);
const segments = new Intl.Segmenter('en', { granularity: 'grapheme' });

export function keyText(key: string, layer: Layer): string {
  if (key === 'Space') return ' ';
  if (key === 'Enter') return '\n';
  const position = letters.indexOf(key);
  if (position < 0 || key.length !== 1) return key;
  if (layer === 'Alt') return alt[position];
  if (layer === 'Sym') return symbols[position];
  return layer === 'Shift' ? key : key.toLowerCase();
}

export function editRange(value: string, start: number, end: number, text: string) {
  if (text !== 'Backspace') return { start, end, text };
  if (start === end && start > 0) start = segments.segment(value).containing(start - 1)!.index;
  return { start, end, text: '' };
}

export type MenuAction = 'up' | 'down' | 'open';

export function shortcut(key: string, layer: Layer, inMenu: boolean) {
  if (layer === 'Alt' && key === 'Enter') return 'home';
  if (layer === 'Alt' && key === 'Backspace') return 'back';
  if (!inMenu) return;
  if (key === 'Enter') return 'open';
  if (layer === 'Alt' && (key === 'E' || key === '2')) return 'up';
  if (layer === 'Alt' && (key === 'X' || key === '8')) return 'down';
}

export function attachKeyboard(editor: HTMLTextAreaElement, navigate: (action: MenuAction) => void, input?: (text: string) => boolean) {
  const panel = document.getElementById('keyboard')!;
  const native = document.getElementById('native') as HTMLInputElement;
  const menu = document.getElementById('menu')!;
  const settings = document.getElementById('display-settings');
  const timer = document.getElementById('timer-app');
  const inMenu = () => !document.querySelector('#contact-input:not([hidden]), #calendar-input:not([hidden]), #clock-input:not([hidden])') && (
    !!document.querySelector('[data-navigation]:not([hidden])') || menu.getClientRects().length > 0 || !!settings?.getClientRects().length || !!timer?.getClientRects().length);
  const keys: HTMLButtonElement[] = [];
  let layer: Layer = null;

  function setLayer(next: Layer) {
    layer = next;
    const menuVisible = inMenu();
    for (const button of keys) {
      const key = button.dataset.key!;
      if (key === 'Alt' || key === 'Sym' || key === 'Shift') button.setAttribute('aria-pressed', String(key === layer));
      const action = shortcut(key, layer, menuVisible);
      if (key === 'Backspace' || key === 'Enter' || (layer === 'Alt' && action)) {
        const label = action ? { home: '⌂', back: '←', up: '↑', down: '↓', open: '↵' }[action] : glyphs.get(key)!;
        button.lastElementChild!.textContent = label;
        button.setAttribute('aria-label', layer === 'Alt' && action ? action : key);
        continue;
      }
      if (!letters.includes(key)) continue;
      const label = layer ? keyText(key, layer) : key;
      button.lastElementChild!.textContent = label;
      button.setAttribute('aria-label', label);
    }
    panel.classList.toggle('alternate', layer === 'Alt' || layer === 'Sym');
  }

  function press(key: string) {
    if (key === 'Alt' || key === 'Shift' || key === 'Sym') {
      setLayer(layer === key ? null : key);
      return;
    }
    const action = shortcut(key, layer, inMenu());
    const text = keyText(key, layer);
    setLayer(null);
    if (action === 'back' || action === 'home') {
      document.getElementById(action)!.click();
      return;
    }
    if (input?.(text)) return;
    if (action) return navigate(action);
    if (!editor.getClientRects().length) {
      if (key === 'Backspace') {
        document.getElementById('back')!.click();
      } else if (menu.getClientRects().length) {
        const items = [...menu.querySelectorAll('button')];
        const match = items.find(item => item.lastChild?.textContent?.toLowerCase().startsWith(text.toLowerCase()));
        match?.click();
      }
      return;
    }
    if (editor.readOnly || editor.disabled) return;
    const change = editRange(editor.value, editor.selectionStart, editor.selectionEnd, text);
    editor.setRangeText(change.text, change.start, change.end, 'end');
    editor.focus({ preventScroll: true });
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  }

  for (const row of rows) {
    const strip = document.createElement('div');
    for (const key of row) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.key = key;
      button.setAttribute('aria-label', key);
      if (letters.includes(key)) {
        const secondary = document.createElement('span');
        secondary.textContent = keyText(key, 'Alt');
        button.append(secondary);
      }
      const label = document.createElement('b');
      label.textContent = glyphs.get(key) ?? key;
      button.append(label);
      button.onmousedown = e => e.preventDefault();
      button.onclick = () => press(key);
      strip.append(button);
      keys.push(button);
    }
    panel.append(strip);
  }
  setLayer(null);
  native.onchange = () => { editor.inputMode = native.checked ? 'text' : 'none'; };
  document.addEventListener('keydown', event => {
    if (event.isComposing || event.metaKey || event.ctrlKey || event.target instanceof HTMLSelectElement) return;
    if (event.altKey) {
      if (event.target !== document.body && !(event.target instanceof Element && event.target.closest('.device'))) return;
      const code = event.code.replace(/^(Key|Digit)/, '');
      if (shortcut(code, 'Alt', inMenu())) {
        event.preventDefault();
        if (!event.repeat) { setLayer('Alt'); press(code); }
      }
      return;
    }
    const key = event.key === ' ' ? 'Space' : event.key.length === 1 ? event.key.toUpperCase() : event.key;
    if (event.target === editor) {
      for (const button of keys) if (button.dataset.key === key) button.classList.add('pressed');
    } else if ((event.target === document.body || menu.contains(event.target as Node)) && menu.getClientRects().length &&
        !event.repeat && /^[a-z]$/i.test(event.key)) {
      event.preventDefault();
      press(key);
    }
  });
  const release = () => { for (const button of keys) button.classList.remove('pressed'); };
  window.addEventListener('keyup', release);
  window.addEventListener('blur', release);
  return () => { setLayer(null); release(); };
}
