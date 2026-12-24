// SPDX-License-Identifier: MPL-2.0
import './scale.ts';
import { connectDisplay } from './display.ts';
import { startCore, type CoreKind } from '../wasm/driver.ts';
import { attachKeyboard } from '../keyboard.ts';
import { capabilities, showFeatures, storageReady } from '../profile.ts';

const element = (id: string) => document.getElementById(id)!;
const button = (id: string) => element(id) as HTMLButtonElement;
const choices = [...document.querySelectorAll<HTMLButtonElement>('[data-engine]')];
const menu = [...document.querySelectorAll<HTMLButtonElement>('#menu button')];
const editor = element('note') as HTMLTextAreaElement;
let display: Awaited<ReturnType<typeof connectDisplay>> | undefined;
const resetKeyboard = attachKeyboard(editor, send);
const status = element('storage');
let device: Awaited<ReturnType<typeof startCore>> | undefined;
let loading = false;

function dirty() {
  return device?.state.page === 'Notes' && editor.value !== device.state.note;
}

function discard() {
  return !dirty() || confirm('Discard unsaved edits?');
}

function feedback() {
  const size = new TextEncoder().encode(editor.value).length;
  const invalid = /[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(editor.value) || !editor.value.isWellFormed();
  editor.readOnly = loading || !device?.state.storage;
  button('save').disabled = editor.readOnly || !dirty() || size === 0 || size > 512 || invalid;
  button('clear').disabled = editor.readOnly || (!device?.state.note && !editor.value);
  element('saved').textContent = size + ' / 512 bytes · ' + (editor.readOnly ? 'Read only' :
    size > 512 ? 'Too long' : invalid ? 'Invalid text' : dirty() ? size ? 'Unsaved' : 'Use Clear' : size ? 'Saved' : 'Empty note');
  const state = device?.state;
  if (state && !loading) showFeatures(capabilities(state.storage, device));
  display?.update(loading ? undefined : state);
}

function render(focus = false) {
  resetKeyboard();
  const state = device?.state;
  const home = state?.page === 'Home';
  const name = state?.identity === 1 ? 'Rust' : 'TinyGo';
  for (const item of choices) {
    const active = !!state && item.dataset.engine === name.toLowerCase();
    item.setAttribute('aria-pressed', String(active));
    item.disabled = loading || active;
  }
  for (const id of ['home', 'back']) button(id).disabled = loading || !state || home;
  button('restart').disabled = loading;
  for (const item of menu) item.disabled = loading || !home;
  if (!state || loading) { feedback(); return; }
  element('active').textContent = name;
  element('page').textContent = state.page;
  element('menu').hidden = !home;
  element('notes').hidden = state.page !== 'Notes';
  element('display-settings').hidden = state.page !== 'Settings';
  const details = element('details');
  details.hidden = state.page !== 'Status' && state.page !== 'About';
  details.textContent = state.page === 'Status' ? name + ' Core. Runtime WebAssembly. Browser storage ' +
    (state.storage ? 'ready.' : 'unavailable.') : 'Tasc. Runtime WebAssembly. Model ' +
      document.querySelector('.device-model')!.textContent + '.';
  for (const [i, item] of menu.entries()) {
    item.classList.toggle('highlight', i === state.selection);
    item.setAttribute('aria-current', String(i === state.selection));
  }
  if (state.page === 'Notes') {
    editor.value = state.note;
    editor.setSelectionRange(state.note.length, state.note.length);
  }
  status.textContent = state.storage ? name + ' Core running locally. Your note stays in this browser.' :
    'Storage unavailable. Allow browser storage, then restart Core.';
  feedback();
  if (focus) (home ? menu[state.selection] : state.page === 'Notes' ? editor : element('page')).focus({ preventScroll: true });
}

async function start(kind: CoreKind) {
  if (loading || !discard()) return;
  loading = true;
  status.textContent = 'Starting WebAssembly…';
  render();
  let storage: Storage | undefined;
  try { storage = window.localStorage; } catch { /* The Core reports unavailable storage. */ }
  try {
    display ??= await connectDisplay(element('frame') as HTMLCanvasElement, editor, storage);
    device = await startCore(kind, storageReady(storage) ? storage : undefined);
  } catch {
    loading = false;
    render();
    status.textContent = 'Could not start this Core. Check WebAssembly support and reload the page.';
    return;
  }
  loading = false;
  render();
}

function send(line: string) {
  if (!device || loading || !discard()) return;
  if (!['Home', 'Settings'].includes(device.state.page) && ['up', 'down', 'open'].includes(line)) return;
  device.command(line, display?.adjust);
  if (device.state.page === 'Notes') {
    const notes = capabilities(device.state.storage, device).app('Notes');
    if (!notes.compatible) {
      device.command('home');
      render(true);
      status.textContent = 'Notes needs ' + notes.missing.join(', ') + '. Settings is still available.';
      return;
    }
  }
  render(true);
}

function save(text: string) {
  if (!device || loading) return;
  try {
    device.save(text);
    render();
  } catch (error) {
    feedback();
    status.textContent = error instanceof Error ? error.message : 'Save unconfirmed.';
  }
}

for (const item of choices) item.onclick = () => start(item.dataset.engine as CoreKind);
for (const [index, item] of menu.entries()) {
  item.onclick = () => {
    if (!device || loading) return;
    const distance = (index - device.state.selection + menu.length) % menu.length;
    const steps = Math.min(distance, menu.length - distance);
    for (let i = 0; i < steps; i++) device.command(steps === distance ? 'down' : 'up');
    send('open');
  };
}
for (const item of document.querySelectorAll<HTMLButtonElement>('[data-setting]')) {
  item.onclick = () => send(item.dataset.setting!);
}
for (const id of ['home', 'back']) button(id).onclick = () => send(id);
button('restart').onclick = () => start(device?.state.identity === 2 ? 'tinygo' : 'rust');
button('save').onclick = () => save(editor.value);
button('clear').onclick = () => { if (confirm('Clear the saved Core note and discard edits?')) save(''); };
editor.oninput = feedback;
window.addEventListener('beforeunload', event => { if (dirty()) event.preventDefault(); });
document.addEventListener('keydown', event => {
  if (loading || event.isComposing || event.repeat || event.target instanceof HTMLSelectElement) return;
  if (event.target === editor && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    button('save').click();
    return;
  }
  if (event.key === 'Escape') { event.preventDefault(); send('back'); return; }
  if (event.target === editor || event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === 'Enter' && event.target instanceof Element && event.target.closest('button,a')) return;
  const key = device?.state.page === 'Settings' && event.key === 'ArrowLeft' ? 'left'
    : device?.state.page === 'Settings' && event.key === 'ArrowRight' ? 'right'
    : new Map([['ArrowUp','up'], ['ArrowDown','down'], ['Enter','open']]).get(event.key);
  if (key) { event.preventDefault(); send(key); }
});
void start('rust');
