// SPDX-License-Identifier: MPL-2.0
type Core = 'rust' | 'tinygo';
type App = 'rust' | 'go';
type Device = { core: Core; app: App; access: 'read' | 'write' };
type Frame = Device & { pixels: string; boot: string[]; output: string[]; revision: string; note?: string };
const appName = { rust: 'Rust', go: 'Go' };
const canvas = document.querySelector('canvas')!;
const ctx = canvas.getContext('2d')!;
const state = document.querySelector<HTMLElement>('#state')!;
const accessLabel = document.querySelector<HTMLElement>('#access-label')!;
const output = document.querySelector<HTMLElement>('#output')!;
const editor = document.querySelector<HTMLElement>('#editor')!;
const note = document.querySelector<HTMLTextAreaElement>('#note')!;
const feedback = document.querySelector<HTMLElement>('#feedback')!;
const save = document.querySelector<HTMLButtonElement>('[data-key=save]')!;
const clear = document.querySelector<HTMLButtonElement>('[data-key=clear]')!;
const serial = document.querySelector('details')!;
const keys: Record<string, string> = { ArrowUp: 'up', ArrowDown: 'down', Enter: 'open', Escape: 'back' };
const buttons = [...document.querySelectorAll('button')];
const selectors = buttons.filter(button => button.hasAttribute('aria-pressed'));
let active: Device | undefined;
let busy = false;
let saved = '';
let revision = '';

function dirty() {
  return !editor.hidden && note.value !== saved;
}

function updateEditor() {
  const bytes = new TextEncoder().encode(note.value).length;
  document.querySelector('#counter')!.textContent = bytes + ' / 512 bytes';
  const invalid = /[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(note.value);
  note.readOnly = busy || active?.access !== 'write';
  save.disabled = note.readOnly || !dirty() || bytes === 0 || bytes > 512 || invalid;
  clear.disabled = note.readOnly || !saved;
  if (!active) feedback.textContent = 'Access unconfirmed';
  else if (active.access === 'read') feedback.textContent = 'Read only';
  else if (bytes > 512) feedback.textContent = 'Note too long';
  else if (invalid) feedback.textContent = 'Remove control characters';
  else if (dirty()) feedback.textContent = bytes ? 'Unsaved changes' : 'Use Clear to delete';
  else feedback.textContent = saved ? 'Saved on device' : 'Empty note';
}
note.addEventListener('input', updateEditor);
window.addEventListener('beforeunload', event => {
  if (dirty()) event.preventDefault();
});

function draw(hex: string) {
  const image = ctx.createImageData(canvas.width, canvas.height);
  if (hex.length * 4 !== canvas.width * canvas.height) throw new Error('Bad frame');
  const ink = [48, 54, 56, 255];
  const paper = [247, 246, 239, 255];
  let offset = 0;
  for (const digit of hex) {
    const value = Number.parseInt(digit, 16);
    for (let mask = 8; mask; mask >>= 1) {
      image.data.set(value & mask ? ink : paper, offset);
      offset += 4;
    }
  }
  ctx.putImageData(image, 0, 0);
}

async function send(key: string) {
  if (busy) return;
  const switching = key.startsWith('boot-');
  if (key === 'access-write' && (!active || !confirm(
    'Allow Notes (' + appName[active.app] + ') to edit and delete the shared note? This device will remember your choice.'
  ))) return;
  if (key === 'save' && save.disabled) return;
  if (key === 'clear') {
    if (clear.disabled || !confirm('Delete the saved note and discard any edits?')) return;
  } else if (key !== 'save' && dirty() && !confirm('Discard unsaved edits?')) return;
  busy = true;
  note.readOnly = true;
  for (const button of buttons) button.disabled = true;
  state.textContent = switching ? 'Building and starting the selected Core…'
    : key.startsWith('access-') ? 'Saving access on the device…'
    : key.startsWith('app-') ? 'Loading the Notes app…' : 'Reading serial output…';
  try {
    const response = await fetch('/input/' + key, {
      method: 'POST', headers: { 'X-Tasc-Console': '1', 'X-Tasc-Revision': revision },
      body: key === 'save' ? note.value : undefined,
      signal: AbortSignal.timeout(switching ? 360000 : 20000),
    });
    if (response.status === 403 || response.status === 412) {
      active = undefined;
      state.textContent = response.status === 403
        ? 'Access denied. Keep a copy of edits and press Home.'
        : 'Device changed elsewhere. Keep a copy of edits and press Home.';
      return;
    }
    if (!response.ok) throw new Error('No frame');
    const frame: Frame = await response.json();
    const { pixels, boot, output: lines, note: text } = frame;
    draw(pixels);
    active = { core: frame.core, app: frame.app, access: frame.access };
    revision = frame.revision;
    output.textContent = [...boot, ...lines].join('\n');
    output.scrollTop = output.scrollHeight;
    const editing = typeof text === 'string';
    if (editing && editor.hidden) serial.open = false;
    if (!editing && !editor.hidden) serial.open = true;
    document.querySelector<HTMLElement>('#navigation')!.hidden = editing;
    editor.hidden = !editing;
    saved = note.value = text ?? '';
    state.textContent = 'QEMU connected · ' + (active.core === 'rust' ? 'Rust' : 'TinyGo') + ' Core';
  } catch {
    active = undefined;
    state.textContent = switching ? 'Core change unconfirmed. Press Home to reconnect.'
      : key === 'save' || key === 'clear'
      ? 'Write unconfirmed. Keep a copy and check QEMU.'
      : 'No frame received. Check QEMU and press Home.';
  } finally {
    busy = false;
    accessLabel.textContent = active ? appName[active.app] + ' access' : 'Note access';
    for (const button of buttons) button.disabled = false;
    for (const button of selectors) {
      const key = button.dataset.key;
      const running = key === 'boot-' + active?.core || key === 'app-' + active?.app || key === 'access-' + active?.access;
      button.setAttribute('aria-pressed', String(running));
      button.disabled = running || !active;
    }
    updateEditor();
  }
}

for (const button of buttons) button.addEventListener('click', () => send(button.dataset.key!));
document.addEventListener('keydown', event => {
  if (event.isComposing || event.repeat) return;
  if (!editor.hidden && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault();
    send('save');
    return;
  }
  if (!editor.hidden && event.key !== 'Escape') return;
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === 'Enter' && event.target instanceof Element && event.target.matches('button,summary')) return;
  const command = keys[event.key];
  if (command) {
    event.preventDefault();
    send(command);
  }
});
send('frame');
