// SPDX-License-Identifier: MPL-2.0
import './scale.ts';
import { connectDisplay } from './display.ts';
import { startCore, type CoreKind } from '../wasm/driver.ts';
import { attachKeyboard } from '../keyboard.ts';
import { capabilities, showFeatures, storageReady } from '../profile.ts';
import { attachController, navigate } from '../input.ts';
import { power, powerSettings } from './power.ts';
import { attachLab } from '../lab.ts';
import { features, type Feature } from '../../firmware/drivers/device.ts';
import { loadWidget, moveFocus, type HistoryAction, type WidgetApp, type WidgetName } from './widgets.ts';
import { fetchTimer, openTimer, type Release, type actions } from './events.ts';

const element = (id: string) => document.getElementById(id)!;
const button = (id: string) => element(id) as HTMLButtonElement;
const choices = [...document.querySelectorAll<HTMLButtonElement>('[data-engine]')];
const menu = [...document.querySelectorAll<HTMLButtonElement>('#menu button')];
const editor = element('note') as HTMLTextAreaElement;
const contactInput = element('contact-input') as HTMLInputElement;
let display: Awaited<ReturnType<typeof connectDisplay>> | undefined;
const resetKeyboard = attachKeyboard(editor, line => {
  const action = device && navigate(device.state.page, { source: 'button', action: line });
  if (action) send(action);
}, widgetKey);
const status = element('storage');
let device: Awaited<ReturnType<typeof startCore>> | undefined;
let loading = false;
let store: Storage | undefined;
let guest: Awaited<ReturnType<typeof openTimer>> | undefined;
let widget: { app: WidgetApp; focus: number; name: WidgetName } | undefined;
let widgetLanguage: Release = 'rust';
const appChoices = [...document.querySelectorAll<HTMLButtonElement>('[data-app], [data-widget]')];
let lastTick = 0;
let release: Release = 'rust';
let prefs = powerSettings();
function powerFlags() {
  const flags = device ? prefs.current(device, device.state.page === 'Sleep', lab) : 0;
  return flags | (lab.sensors ? 0 : power.sensorsOff);
}
const lab = attachLab(() => {
  if (!device || loading) return;
  if (device.state.page === 'Timer' && !activeRequirements().compatible) {
    suspend();
    device.command('home');
    render();
    status.textContent = (widget?.app.title ?? 'Timer') + ' paused. Restore its required services in Hardware lab.';
  } else {
    feedback();
    if (lab.storage !== 'ready') status.textContent = 'Simulated storage ' + lab.storage + '. Saving is disabled.';
    else if (!dirty()) render();
    else status.textContent = 'Storage restored. Your draft is still open.';
  }
});
const builds = document.createElement('fieldset');
builds.innerHTML = '<legend>Timer package</legend><div><button data-guest="rust">Rust · v1</button><button data-guest="go">Go · v2</button></div>';
element('hardware-lab').querySelector(':scope > button')!.before(builds);
const controller = attachController(element('hardware-lab').querySelector('[data-lab=controller]')!.closest('fieldset')!, input => {
  const action = device && navigate(device.state.page, input);
  if (action) send(action);
});
controller('none');
function profile() { return capabilities(!!device?.state.storage, device, undefined, lab, powerFlags()); }
function activeRequirements() {
  return widget ? profile().check({ requires: ['display', 'storage'], optional: ['keyboard', 'touch'] }) : profile().app('Timer');
}
function enabled() { return profile().masks.enabled; }

const sections: [string, Feature[]][] = [
  ['Display', ['display', 'epaper', 'monochrome', 'grayscale', 'color', 'partial-refresh']],
  ['Input', ['keyboard', 'touch', 'buttons', 'trackball']],
  ['Services', ['storage', 'clock', 'timer']],
  ['Sensors', ['battery', 'gnss', 'imu']],
  ['Radios', ['wifi', 'bluetooth', 'lora']],
];
function describeDevice(page: number, masks: ReturnType<typeof profile>['masks']) {
  const [title, items] = sections[page];
  return title + ' ' + (page + 1) + ' of ' + sections.length + '. ' + items.map(name => {
    const bit = 1 << features.indexOf(name);
    return name + ' ' + (!(masks.supported & bit) ? 'unsupported' : !(masks.ready & bit)
      ? 'not ready' : masks.enabled & bit ? 'ready' : 'blocked');
  }).join('. ');
}
function timerAction(action: keyof typeof actions, value = 0) {
  if (!guest || device?.state.page !== 'Timer') return;
  try {
    guest.send(action, value);
    if (action !== 'tick') lastTick = performance.now();
  } catch (error) {
    status.textContent = (error as Error).message;
  }
  feedback();
}
function advance() {
  if (device?.state.page !== 'Timer' || !guest?.view().running) return;
  const elapsed = Math.floor((performance.now() - lastTick) / 1000);
  if (elapsed > 0) {
    lastTick += elapsed * 1000;
    timerAction('tick', elapsed);
  }
}
function suspend() {
  advance();
  if (guest?.view().running) timerAction('suspend');
}
window.setInterval(advance, 200);
window.addEventListener('pagehide', suspend);

// Both cores expose a single event-app slot. Timer is its original command name.
async function selectApp(name: string, language: Release) {
  if (loading || !device || device.state.page === 'Sleep' || !discard()) return;
  suspend();
  device.command('home');
  if (name === 'timer') {
    widget = undefined;
    send('timer');
    return;
  }
  loading = true;
  render();
  try {
    const selected = name === 'ledger' || name === 'contacts' ? name : 'calculator';
    const app = await loadWidget(selected, language, enabled);
    widget = { app, focus: 0, name: selected };
    widgetLanguage = language;
    guest = undefined;
    element('widget-keys').style.gridTemplateColumns = 'repeat(' + app.columns + ', minmax(0, 1fr))';
    element('widget-keys').replaceChildren(...app.buttons.map(({ label, action }, index) => {
      const key = document.createElement('button');
      key.textContent = label;
      key.dataset.action = action;
      key.onclick = () => pressWidget(index);
      return key;
    }));
    device.command('timer');
    loading = false;
    render(true);
  } catch (error) {
    loading = false;
    render(true);
    status.textContent = (error as Error).message;
  }
}

function applyWidget(action: (app: WidgetApp) => void) {
  if (loading || !widget || device?.state.page !== 'Timer') return;
  try {
    action(widget.app);
    render(true);
  } catch (error) { status.textContent = (error as Error).message; }
}

function pressWidget(index: number) {
  applyWidget(app => {
    widget!.focus = index;
    app.press(app.buttons[index].action);
  });
}

function widgetKey(key: string) {
  if (!widget || device?.state.page !== 'Timer' || loading) return false;
  if (widget.name === 'contacts') {
    const editing = !contactInput.hidden;
    if (editing && key.length === 1 && key !== '\n') {
      applyWidget(app => app.paste(key));
      return true;
    }
    const caption = widget.app.view().caption;
    const confirming = caption.startsWith('Delete?');
    let action = key.toUpperCase();
    if (key === 'Escape' && (editing || confirming || caption.startsWith('*'))) action = 'X';
    if (key === 'Backspace' && editing) action = 'B';
    if ((key === 'Enter' || key === '\n') && (editing || confirming)) action = 'K';
    if (key === 'ArrowLeft' && !editing) action = '<';
    if (key === 'ArrowRight' && !editing) action = '>';
    const index = widget.app.buttons.findIndex(b => b.action === action);
    if (index < 0) return false;
    pressWidget(index);
    return true;
  }
  if (widget.name === 'ledger') {
    const index = widget.app.buttons.findIndex(b => b.action === key.toLowerCase());
    if (index < 0) return false;
    pressWidget(index);
    return true;
  }
  const command = key.toUpperCase();
  if (['H', 'J', 'R'].includes(command)) {
    applyWidget(app => app.history(command === 'H' ? 'older' : command === 'J' ? 'newer' : 'recall'));
    return true;
  }
  if (command === 'Y' || command === 'V') {
    button(command === 'Y' ? 'copy-value' : 'paste-value').click();
    return true;
  }
  const action = key === 'Backspace' ? 'B' : key === 'Delete' ? 'C' : key === ',' ? '.' : command;
  const index = widget.app.buttons.findIndex(b => b.action === action);
  if (index < 0) return false;
  pressWidget(index);
  return true;
}

for (const item of appChoices) item.onclick = () =>
  selectApp(item.dataset.app ?? widget?.name ?? 'calculator', item.dataset.widget as Release ?? widgetLanguage);
for (const item of document.querySelectorAll<HTMLButtonElement>('[data-history]')) {
  item.onclick = () => {
    const action = item.dataset.history as HistoryAction;
    if (action === 'erase-history' && !confirm('Clear Calculator history on this browser?')) return;
    applyWidget(app => app.history(action));
  };
}
let clipboard = '';
button('copy-value').onclick = async () => {
  const active = widget;
  if (!active) return;
  try { clipboard = active.app.copy(); }
  catch (error) { status.textContent = (error as Error).message; return; }
  try {
    await navigator.clipboard.writeText(clipboard);
    if (active === widget) status.textContent = 'Copied ' + clipboard + '.';
  } catch { window.prompt('Copy this value', clipboard); }
};
button('paste-value').onclick = async () => {
  const active = widget;
  let input: string | null;
  try { input = await navigator.clipboard.readText(); }
  catch { input = window.prompt('Paste a number', clipboard); }
  if (input !== null && active === widget) applyWidget(app => app.paste(input));
};
// Mobile keyboards may send input without keydown. The guest owns the draft.
contactInput.oninput = event => {
  if (event instanceof InputEvent && event.isComposing) return;
  const text = contactInput.value;
  contactInput.value = '';
  if (text && !contactInput.hidden) applyWidget(app => app.paste(text));
};
contactInput.onbeforeinput = event => {
  if (event.inputType === 'deleteContentBackward') {
    event.preventDefault();
    widgetKey('Backspace');
  }
};
document.addEventListener('paste', event => {
  if (device?.state.page !== 'Timer' || !event.clipboardData ||
      (widget?.name !== 'calculator' && contactInput.hidden) ||
      (event.target instanceof Element && event.target.closest('aside,header'))) return;
  event.preventDefault();
  applyWidget(app => app.paste(event.clipboardData!.getData('text/plain')));
});
document.addEventListener('copy', event => {
  if (device?.state.page !== 'Timer' || !event.clipboardData || window.getSelection()?.toString() ||
      (event.target instanceof Element && event.target.closest('aside,header'))) return;
  if (widget?.name !== 'calculator' && !(widget?.name === 'contacts' && /^[#*]\d\d /.test(widget.app.view().caption))) return;
  event.preventDefault();
  applyWidget(app => event.clipboardData!.setData('text/plain', app.copy()));
});

async function launchTimer() {
  if (!device || !store || !activeRequirements().compatible) {
    device?.command('home');
    render(true);
    status.textContent = 'Timer needs ' + profile().app('Timer').missing.join(', ') + '. Check Hardware lab.';
    return;
  }
  loading = true;
  try {
    guest ??= await openTimer(release, await fetchTimer(release), store, enabled);
    lastTick = performance.now();
    loading = false;
    render(true);
  } catch (error) {
    loading = false;
    device.command('home');
    render(true);
    status.textContent = (error as Error).message;
  }
}

function dirty() {
  return device?.state.page === 'Notes' && editor.value !== device.state.note;
}

function discard() {
  return !dirty() || confirm('Discard unsaved edits?');
}

function feedback() {
  const size = new TextEncoder().encode(editor.value).length;
  const invalid = /[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(editor.value) || !editor.value.isWellFormed();
  editor.readOnly = loading || !device?.state.storage || lab.storage !== 'ready';
  button('save').disabled = editor.readOnly || !dirty() || size === 0 || size > 512 || invalid;
  button('clear').disabled = editor.readOnly || (!device?.state.note && !editor.value);
  element('saved').textContent = size + ' / 512 bytes · ' + (editor.readOnly ? 'Read only' :
    size > 512 ? 'Too long' : invalid ? 'Invalid text' : dirty() ? size ? 'Unsaved' : 'Use Clear' : size ? 'Saved' : 'Empty note');
  const state = device?.state;
  const services = profile();
  const flags = powerFlags();
  if (state && !loading) showFeatures(services);
  lab.setPolicy(!!(flags & power.sensorsOff) && lab.sensors, !!(flags & power.asleep));
  element('running').classList.toggle('no-touch', !lab.touch);
  controller(lab.controller);
  if (state?.page === 'Device') element('device-values').textContent = describeDevice(state.selection, services.masks);
  if (state?.page === 'Power') {
    document.querySelector('[data-setting=saver-toggle]')!.setAttribute('aria-pressed', String(!!(flags & power.saver)));
    document.querySelector('[data-setting=sensors-toggle]')!.setAttribute('aria-pressed', String(!(flags & power.blockSensors)));
    element('power-values').textContent = (lab.battery === null ? 'Battery unknown' :
      lab.battery + '%' + (lab.charging ? ' charging' : ' battery')) +
      (flags & power.saving ? flags & power.saver ? '. Saver on' : '. Auto saver' : '. Normal') +
      (flags & power.sensorsOff ? '. Sensors off' : '. Sensors allowed') +
      (flags & power.error ? '. Not saved.' : '.') +
      ' Selected ' + ['Battery saver', 'Sensors', 'Sleep now'][state.selection] + '.';
  }
  if (state?.page === 'Timer' && widget) {
    const { caption, value } = widget.app.view();
    element('widget-output').textContent = caption + ' ' + value;
    for (const [i, key] of [...element('widget-keys').children].entries()) key.setAttribute('aria-current', String(widget.focus === i));
  }
  const timer = state?.page === 'Timer' && !widget ? guest?.view() : undefined;
  if (timer) {
    element('countdown').textContent = timer.remaining + ' seconds remaining, ' +
      (timer.running ? 'running' : 'paused') + '. Preset ' + timer.duration / 60 + ' minutes.';
    element('timer-toggle').textContent = timer.running ? 'Pause' : timer.remaining ? 'Start' : 'Again';
    button('timer-previous').disabled = button('timer-next').disabled = timer.running;
    button('timer-access').setAttribute('aria-pressed', String(timer.writable));
  }
  display?.update(loading ? undefined : state && { ...state, storage: state.storage && lab.storage === 'ready' }, timer, { ...services.masks, flags }, widget);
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
  menu[4].textContent = widget?.app.title ?? 'Timer';
  builds.hidden = !!widget;
  element('widget-releases').hidden = !widget;
  const ledger = widget?.name === 'ledger';
  const contacts = widget?.name === 'contacts' && state?.page === 'Timer';
  const field = contacts && widget?.app.view().caption.match(/^(Name|Phone|Find)\b/)?.[1];
  contactInput.hidden = !field;
  if (field) {
    contactInput.setAttribute('aria-label', 'Contacts · ' + field);
    contactInput.inputMode = field === 'Phone' ? 'tel' : 'text';
    contactInput.enterKeyHint = field === 'Name' ? 'next' : field === 'Find' ? 'search' : 'done';
  } else contactInput.value = '';
  element('contacts-help').hidden = !contacts;
  element('widget-actions').hidden = widget?.name !== 'calculator' || state?.page !== 'Timer';
  element('ledger-help').hidden = !ledger || state?.page !== 'Timer';
  const releases = element('widget-releases');
  releases.setAttribute('aria-label', (widget?.app.title ?? 'App') + ' package');
  const versions = widget?.name === 'calculator' ? ['Rust · v5', 'Go · v6'] : ['Rust · v1', 'Go · v2'];
  for (const [i, button] of [...releases.children].entries()) button.textContent = versions[i];
  for (const item of appChoices) {
    item.disabled = loading || !state || state.page === 'Sleep';
    item.setAttribute('aria-pressed', String(item.dataset.widget
      ? item.dataset.widget === widgetLanguage : item.dataset.app === (widget?.name ?? 'timer')));
  }
  for (const id of ['home', 'back']) button(id).disabled = loading || !state || home;
  for (const button of builds.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.guest === release));
    button.disabled = loading;
  }
  button('restart').disabled = loading;
  for (const item of menu) item.disabled = loading || !home;
  if (!state || loading) { feedback(); return; }
  element('active').textContent = name;
  element('page').textContent = state.page === 'Timer' && widget ? widget.app.title : state.page;
  element('menu').hidden = !home;
  element('notes').hidden = state.page !== 'Notes';
  element('timer-app').hidden = state.page !== 'Timer' || !!widget;
  element('widget-app').hidden = state.page !== 'Timer' || !widget;
  element('display-settings').hidden = state.page !== 'Settings';
  element('power-settings').hidden = state.page !== 'Power';
  element('inspector').hidden = state.page !== 'Device';
  element('wake').hidden = state.page !== 'Sleep';
  const details = element('details');
  details.hidden = state.page !== 'Status' && state.page !== 'About';
  details.textContent = state.page === 'Status' ? name + ' Core. Runtime WebAssembly. Browser storage ' +
    (state.storage && lab.storage === 'ready' ? 'ready.' : 'unavailable.') : 'Tasc. Runtime WebAssembly. Model ' +
      document.querySelector('.device-model')!.textContent + '.';
  for (const [i, item] of menu.entries()) {
    item.classList.toggle('highlight', i === state.selection);
    item.setAttribute('aria-current', String(i === state.selection));
  }
  if (state.page === 'Notes') {
    editor.value = state.note;
    editor.setSelectionRange(state.note.length, state.note.length);
  }
  status.textContent = state.page === 'Sleep' ? 'Asleep. Press a key or tap the display to wake.' :
    state.page === 'Power' ? 'Auto saver starts at 10% or less when unplugged. Saver suspends sensor access.' :
    state.page === 'Device' ? 'Use Prev and Next to inspect all five groups. Virtual inputs and services are listed in Hardware lab.' :
    state.page === 'Timer' && widget ? widget.app.title + ' · ' + versions[widgetLanguage === 'go' ? 1 : 0].replace(' · ', ' ') +
      (widget.app.persistent ? (contacts ? '. Up to 64 contacts saved in this browser.' :
        ledger ? '. Sample entries saved in this browser.' : '. Last 10 operations saved in this browser.') :
        '. Session only. Reload to reconnect storage.') :
    state.page === 'Timer' ? 'Timer · ' + (release === 'go' ? 'Go v2' : 'Rust v1') +
    '. Auto-save stores private progress. Leaving Timer pauses it.' :
    state.storage && lab.storage === 'ready' ? name + ' Core running locally. Your note stays in this browser.' :
    'Storage unavailable. Allow browser storage, then restart Core.';
  feedback();
  if (focus && (contactInput.hidden || document.activeElement !== contactInput))
    (home ? menu[state.selection] : state.page === 'Notes' ? editor : element('page')).focus({ preventScroll: true });
}

async function start(kind: CoreKind, appName: string | null = widget?.name ?? null) {
  if (loading || !discard()) return;
  suspend();
  guest = undefined;
  loading = true;
  status.textContent = 'Starting WebAssembly…';
  render();
  let storage: Storage | undefined;
  try { storage = window.localStorage; } catch { /* The Core reports unavailable storage. */ }
  try {
    display ??= await connectDisplay(element('frame') as HTMLCanvasElement, editor, lab, storage);
    store = storageReady(storage) ? storage : undefined;
    device = await startCore(kind, store);
    prefs = powerSettings(storage);
  } catch {
    loading = false;
    render();
    status.textContent = 'Could not start this Core. Check WebAssembly support and reload the page.';
    return;
  }
  loading = false;
  if (appName === 'calculator' || appName === 'ledger' || appName === 'contacts') return selectApp(appName, widgetLanguage);
  render();
}

function send(line: string) {
  if (!device || loading || !discard()) return;
  if (device.state.page === 'Timer' && widget) {
    if (line === 'open') return pressWidget(widget.focus);
    if (['up', 'down', 'left', 'right'].includes(line)) {
      widget.focus = moveFocus(widget.app, widget.focus, line);
      return render(true);
    }
  } else if (device.state.page === 'Timer') {
    advance();
    if (line === 'open') return timerAction('toggle');
    if (line === 'up' || line === 'left') return timerAction('previous');
    if (line === 'down' || line === 'right') return timerAction('next');
    suspend();
  }
  if (['up', 'down', 'open', 'left', 'right'].includes(line) &&
      !['Home', 'Settings', 'Power', 'Device', 'Sleep'].includes(device.state.page)) return;
  device.command(line, action => {
    if (action === 13 || action === 14) prefs.toggle(action, lab.storage === 'ready');
    else display?.adjust(action);
  });
  if (device.state.page === 'Timer') {
    if (!widget) return void launchTimer();
    if (!activeRequirements().compatible) {
      device.command('home');
      render(true);
      status.textContent = widget.app.title + ' needs display and storage. Check Hardware lab.';
      return;
    }
  }
  if (device.state.page === 'Notes') {
    const notes = profile().app('Notes');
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
  if (!device || loading || lab.storage !== 'ready') return;
  try {
    device.save(text);
    render();
  } catch (error) {
    feedback();
    status.textContent = error instanceof Error ? error.message : 'Save unconfirmed.';
  }
}

for (const item of choices) item.onclick = () => start(item.dataset.engine as CoreKind);
for (const item of builds.querySelectorAll('button')) item.onclick = () => {
  if (loading || !device || item.dataset.guest === release || !discard()) return;
  suspend();
  guest = undefined;
  release = item.dataset.guest as Release;
  if (device.state.page === 'Timer') void launchTimer();
  else render();
};
button('timer-toggle').onclick = () => send('open');
button('timer-reset').onclick = () => timerAction('reset');
button('timer-previous').onclick = () => send('up');
button('timer-next').onclick = () => send('down');
button('timer-access').onclick = () => {
  if (!guest || loading) return;
  const write = !guest.view().writable;
  if (write && !confirm('Allow Timer to save its own progress in this browser?')) return;
  try { guest.access(write); }
  catch (error) { status.textContent = (error as Error).message; }
  feedback();
};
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
  if (device?.state.page !== 'Sleep' || event.repeat || event.isComposing || event.ctrlKey || event.metaKey ||
      event.altKey || event.key === 'Tab' || (event.target instanceof Element && event.target.closest('aside,header'))) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  send('wake');
}, true);
element('keyboard').addEventListener('click', event => {
  if (device?.state.page === 'Sleep') {
    event.stopPropagation();
    send('wake');
  }
}, true);
document.addEventListener('keydown', event => {
  if (loading || event.isComposing || event.repeat || event.target instanceof HTMLSelectElement) return;
  if (event.target === editor && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    button('save').click();
    return;
  }
  if (event.target instanceof Element && event.target.closest('aside,header')) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    if (!widgetKey(event.key)) send('back');
    return;
  }
  if (event.target === editor || event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === 'Enter' && event.target instanceof Element && event.target.closest('button,a')) return;
  if (widgetKey(event.key)) { event.preventDefault(); return; }
  const key = device && navigate(device.state.page, { source: 'keyboard', key: event.key });
  if (key) { event.preventDefault(); send(key); }
});
void start('rust', new URLSearchParams(location.search).get('app'));
