// SPDX-License-Identifier: MPL-2.0
import './scale.ts';
import { findPanel } from '../find-panel.ts';
import { createFinder, finderLabels, phonePanel } from '../finder.ts';
import { connectDisplay } from './display.ts';
import { startCore, type CoreKind } from '../wasm/driver.ts';
import { attachKeyboard } from '../keyboard.ts';
import { capabilities, showFeatures, storageReady } from '../profile.ts';
import { attachController, navigate } from '../input.ts';
import { organizer, type OrganizerView } from './organizer.ts';
import { deviceStore, type Store } from './cartridge.ts';
import { attachCartridge } from './cartridge-panel.ts';
import { protectedPanel } from './protected-panel.ts';
import { openClock, type ClockView } from './clock.ts';
import { power, powerSettings } from './power.ts';
import { attachLab, samples } from '../lab.ts';
import { features, type Feature } from '../../firmware/drivers/device.ts';
import { virtualDevices } from './peripherals.ts';
import { confirming, copyAvailable, editField, numericApp, numericKey, textApp } from '../widget-input.ts';
import { isWidgetName, loadWidget, moveFocus, type HistoryAction, type WidgetApp, type WidgetName } from './widgets.ts';
import { fetchTimer, openTimer, type Release, type actions } from './events.ts';

const protection = await protectedPanel();
const element = (id: string) => document.getElementById(id)!;
const button = (id: string) => element(id) as HTMLButtonElement;
const choices = [...document.querySelectorAll<HTMLButtonElement>('[data-engine]')];
const menu = [...document.querySelectorAll<HTMLButtonElement>('#menu button')];
const editor = element('note') as HTMLTextAreaElement;
const contactInput = element('contact-input') as HTMLInputElement;
const calendarInput = element('calendar-input') as HTMLInputElement;
const clockInput = element('clock-input') as HTMLInputElement;
const clockKeys = [...document.querySelectorAll<HTMLButtonElement>('[data-clock]')];
const reminder = button('reminder');
let calendar: Awaited<ReturnType<typeof organizer>> | undefined;
let clock: ReturnType<typeof openClock> | undefined;
let display: Awaited<ReturnType<typeof connectDisplay>> | undefined;
const resetKeyboard = attachKeyboard(editor, line => {
  const action = device && navigate(device.state.page, { source: 'button', action: line });
  if (action) send(action);
}, widgetKey);
const status = element('storage');
let device: Awaited<ReturnType<typeof startCore>> | undefined;
let loading = false;
let store: Store | undefined;
let guest: Awaited<ReturnType<typeof openTimer>> | undefined;
let widget: { app: WidgetApp; focus: number; name: WidgetName } | undefined;
let widgetLanguage: Release = 'rust';
const appChoices = [...document.querySelectorAll<HTMLButtonElement>('[data-app], [data-widget]')];
document.querySelector<HTMLButtonElement>('[data-app=secure-note]')!.hidden = !protection || protection.guest;
let lastTick = 0;
let release: Release = 'rust';
let prefs = powerSettings();
const slot = attachCartridge(() => !loading && discard(),
  () => start(device?.state.identity === 2 ? 'tinygo' : 'rust', null, true), send, protection);
function powerFlags() {
  const flags = device ? prefs.current(device, device.state.page === 'Sleep', lab) : 0;
  return flags | (lab.sensors ? 0 : power.sensorsOff);
}
let finder: ReturnType<typeof createFinder> | undefined;
const nearby = element('nearby-lab') as HTMLDetailsElement;
const findLab = findPanel(element('find-lab') as HTMLDetailsElement, (_, flags, age, hops) =>
  !loading && device && finder?.view().mesh ? device.findRoute(flags, age, hops) : 0);
const showPhone = phonePanel(nearby, (action, phone) => {
  if (!device || !finder || loading) return;
  const result = finder.peer(action, phone);
  if (result === 'pending') resetFinderSelection();
  render();
  showPhone({ ...finder.view(), result }, false);
});
function resetFinderSelection() {
  if (device?.state.page === 'Finder' && device.state.selection) device.command('left');
}
window.setInterval(() => {
  if (finder && !loading && finder.view().state && finder.tick()) {
    resetFinderSelection();
    render();
  }
}, 250);
const fieldBus = virtualDevices(() => slot.device);
const lab = attachLab(previous => {
  if (previous.gnss !== lab.gnss || previous.sensors !== lab.sensors) {
    fieldBus.sample(samples(lab).gnss?.fix);
    refreshSample();
  }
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
function profile() { return capabilities(!!device?.state.storage, device, undefined, lab, powerFlags(), !!protection && !protection.guest, fieldBus.active); }
function activeRequirements() {
  return widget ? profile().check({ requires: ['display', 'storage'], optional: ['keyboard', 'touch'] }) : profile().app('Timer');
}
function enabled() { return profile().masks.enabled; }

function refreshSample() {
  if (!loading && device?.state.page === 'Timer' && (widget?.name === 'trail' || widget?.name === 'find-me'))
    widget.app.press(widget.name === 'trail' ? 'R' : 'L');
}
function fieldStatus() {
  const active = fieldBus.active;
  button('debug-on').setAttribute('aria-pressed', String(active));
  button('debug-off').setAttribute('aria-pressed', String(!active));
  element('field-controls').hidden = !active;
  if (!device || !active) return;
  const peer = slot.device === 'A' ? 'B' : 'A';
  const mask = enabled();
  const gps = ['off', 'searching', 'fresh', 'expired', 'blocked'][fieldBus.status(mask)];
  const ready = profile().enabled.includes('lora');
  element('field-status').textContent = 'Device ' + slot.device + ' · GPS ' + gps + ' · virtual radio ' + (ready ? 'ready' : 'blocked');
  for (const item of document.querySelectorAll<HTMLButtonElement>('[data-deliver], [data-drop]')) {
    const network = Number(item.dataset.deliver ?? item.dataset.drop);
    item.disabled = !ready || !fieldBus.pending(network);
    const name = network === 2 ? 'Meshtastic' : 'MeshCore';
    if (item.dataset.deliver) {
      const label = name + ' · Deliver to ' + peer;
      if (item.textContent !== label) item.textContent = label;
    }
    else item.setAttribute('aria-label', 'Drop ' + name);
    item.onclick = () => {
      if (profile().enabled.includes('lora')) fieldBus.finish(network, item.dataset.deliver ? peer : undefined);
      fieldStatus();
    };
  }
}
function debug(on: boolean) {
  fieldBus.setActive(on);
  if (on) fieldBus.sample(samples(lab).gnss?.fix);
  if (widget?.name === 'mesh') void selectApp('mesh', widgetLanguage);
  else { refreshSample(); render(); }
}
button('debug-on').onclick = () => debug(true);
button('debug-off').onclick = () => debug(false);
for (const item of document.querySelectorAll<HTMLButtonElement>('[data-fix]')) item.onclick = () => {
  const point = item.dataset.fix;
  lab.setGNSS(point === 'expired' ? 'rome' : point as typeof lab.gnss);
  fieldBus.sample(samples(lab).gnss?.fix, point === 'expired');
  refreshSample();
  render();
};
let previousFix = 0;
window.setInterval(() => {
  if (!device || !fieldBus.active || loading) return;
  const next = fieldBus.status(enabled());
  if (previousFix === 2 && next !== 2) { refreshSample(); render(); }
  previousFix = next;
  fieldStatus();
}, 1000);

function currentTime() {
  return clock && profile().enabled.includes('clock') ? clock.now() : '';
}
let lastMinute = '';
function tickClock() {
  if (!device || loading || !calendar) return;
  const stamp = currentTime();
  calendar.tick(stamp);
  if (device.state.page === 'Sleep' && calendar.wake) return send('wake');
  if (device.state.page === 'Calendar') {
    calendar.refresh();
    feedback();
  } else if (stamp !== lastMinute) feedback();
}
window.setInterval(tickClock, 1000);
document.addEventListener('visibilitychange', tickClock);
window.addEventListener('pageshow', tickClock);

function showClock(view: ClockView) {
  const { mode, stamp, zone, hint, automatic } = view;
  const title = ['Source', 'Time zone', 'Date', 'Time', 'Save'][mode];
  const message = [title, automatic ? 'GPS auto' : 'Manual', zone, stamp, hint].join(' ');
  if (element('clock-output').textContent !== message) element('clock-output').textContent = message;
  clockInput.hidden = automatic || (mode !== 2 && mode !== 3);
  clockInput.dataset.field = String(mode);
  clockInput.setAttribute('aria-label', 'Clock · ' + title);
  clockInput.enterKeyHint = mode === 2 ? 'next' : 'done';
  for (const key of clockKeys) {
    const command = key.dataset.clock;
    key.hidden = command === 'clk-bk' && clockInput.hidden;
    key.disabled = automatic && (command === 'clk-date' || command === 'clk-time');
    if (command === 'clk-source') key.setAttribute('aria-pressed', String(automatic));
  }
}
function clockAction(command: string, text = ''): void {
  if (device?.state.page !== 'Clock' || !clock || loading) return;
  const { mode } = clock.view();
  if (command === 'clk-cancel') return send('back');
  if (command === 'left' || command === 'right')
    command = !mode ? 'clk-source' : command === 'left' ? 'clk-minus' : 'clk-plus';
  if (command === 'open') command = !mode ? 'clk-source' : mode === 4 ? 'clk-save' : 'down';
  if (clock.action(command, profile().enabled.includes('storage'), text)) return send('back');
  render(true);
}
for (const key of clockKeys) key.onclick = () => {
  clockAction(key.dataset.clock!);
  if (!clockInput.hidden && (key.dataset.clock === 'clk-date' || key.dataset.clock === 'clk-time'))
    clockInput.focus({ preventScroll: true });
};
clockInput.oninput = event => {
  if (event instanceof InputEvent && event.isComposing) return;
  const text = clockInput.value;
  clockInput.value = '';
  if (text && !clockInput.hidden) clockAction('clk-type', text);
};
clockInput.onbeforeinput = event => {
  if (event.inputType === 'deleteContentBackward') {
    event.preventDefault();
    clockAction('clk-bk');
  }
};

function calendarAction(command: string, text = '') {
  if (!calendar || loading || device?.state.page !== 'Calendar') return;
  calendar.tick(currentTime());
  if (calendar.action(command, text)) {
    device.command('back');
    render(true);
  } else feedback();
}
const calendarButtons = ['org-left', 'open', 'org-right'].map(command => {
  const key = document.createElement('button');
  key.onclick = () => {
    calendarAction(command);
    if (!calendarInput.hidden) calendarInput.focus({ preventScroll: true });
    else element('page').focus({ preventScroll: true });
  };
  element('calendar-keys').append(key);
  return key;
});
function showCalendar(view: OrganizerView) {
  const { labels, mode } = view;
  const output = element('calendar-output');
  const description = labels.slice(0,9).filter(Boolean).join(' · ');
  if (description !== output.textContent) output.textContent = description;
  for (const [i, key] of calendarButtons.entries()) {
    key.textContent = labels[i+9];
    key.disabled = !labels[i+9];
  }
  calendarInput.hidden = !mode;
  if (mode) {
    calendarInput.setAttribute('aria-label', labels.slice(0,2).join(' · '));
    calendarInput.inputMode = mode === 1 ? 'text' : 'numeric';
    calendarInput.enterKeyHint = 'next';
  }
}
for (const el of document.querySelectorAll<HTMLButtonElement>('[data-organizer]')) {
  el.onclick = () => calendarAction(el.dataset.organizer!);
}
const packages = [...document.querySelectorAll<HTMLButtonElement>('[data-package]')];
function packageControls() {
  for (const el of packages) {
    const id = el.dataset.package!;
    el.disabled = loading || !calendar;
    el.textContent = (calendar?.installed(id) ? 'Remove ' : 'Install ') + id[0].toUpperCase() + id.slice(1);
  }
}
for (const el of packages) el.onclick = () => {
  if (!calendar || loading || !discard()) return;
  const id = el.dataset.package!;
  if (calendar.installed(id) && !confirm('Remove the local copy of ' + id + '? Existing records and cartridge copies will be kept.')) return;
  if (!calendar.toggle(id)) { status.textContent = 'Package change was not saved. Restart Core and check storage.'; return; }
  packageControls();
  if (device?.state.page === 'Calendar') render(true);
};
calendarInput.oninput = event => {
  if (event instanceof InputEvent && event.isComposing) return;
  const text = calendarInput.value;
  calendarInput.value = '';
  if (text && !calendarInput.hidden) calendarAction('cal-type', text);
};
calendarInput.onbeforeinput = event => {
  if (event.inputType === 'deleteContentBackward') {
    event.preventDefault();
    calendarAction('cal-bk');
  }
};
reminder.onclick = () => send('notifications');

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
    if (name === 'secure-note' && (!protection || protection.guest)) throw Error('Open Secure Note in encrypted storage mode.');
    if (!isWidgetName(name)) throw Error('Unknown app');
    const selected = name;
    if (selected === 'find-me') language = 'rust';
    const backend = selected === 'calculator' && slot.card?.options.database
      ? await slot.card.calculatorDatabase()
      : selected === 'contacts' && slot.card?.options.contacts ? await slot.card.contactsDatabase() : store ?? null;
    const app = await loadWidget(selected, language, enabled, backend, fieldBus);
    widget = { app, focus: 0, name: selected };
    if (['mesh', 'trail', 'find-me'].includes(selected)) (element('field-lab') as HTMLDetailsElement).open = true;
    widgetLanguage = language;
    guest = undefined;
    element('widget-keys').style.gridTemplateColumns = 'repeat(' + app.columns + ', minmax(0, 1fr))';
    element('widget-keys').replaceChildren(...app.buttons.map(({ label, action }, index) => {
      const key = document.createElement('button');
      key.textContent = label;
      key.dataset.action = action;
      key.disabled = app.blocked(action);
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
  if (clock && device?.state.page === 'Clock' && !loading) {
    if (key === 'Enter' || key === '\n') clockAction('open');
    else if (key === 'Backspace' && !clockInput.hidden) clockAction('clk-bk');
    else if (key.length === 1 && !clockInput.hidden) clockAction('clk-type', key);
    else return false;
    return true;
  }
  if (calendar && device?.state.page === 'Calendar' && !loading) {
    const mode = calendar.mode;
    if (mode >= 1 && mode <= 3 && key.length === 1 && key !== '\n') {
      calendarAction('cal-type', key);
      return true;
    }
    const command = key === 'Escape' ? 'back'
      : key === 'Backspace' && mode ? 'cal-bk'
      : key === 'Enter' || key === '\n' ? 'open'
      : key === 'ArrowLeft' ? 'left' : key === 'ArrowRight' ? 'right'
      : key === 'ArrowUp' ? 'up' : key === 'ArrowDown' ? 'down'
      : !mode ? new Map([['n', 'org-left'], ['[', 'org-left'], [']', 'org-right']]).get(key.toLowerCase()) : undefined;
    if (!command) return false;
    calendarAction(command);
    return true;
  }
  if (!widget || device?.state.page !== 'Timer' || loading) return false;
  if (textApp(widget.name)) {
    const editing = !contactInput.hidden;
    if (editing && key.length === 1 && key !== '\n') {
      applyWidget(app => app.paste(key));
      return true;
    }
    const caption = widget.app.view().caption;
    const confirm = confirming(caption);
    let action = key.toUpperCase();
    if (key === 'Escape' && (editing || confirm || caption.startsWith('*'))) action = 'X';
    if (key === 'Backspace' && editing) action = 'B';
    if ((key === 'Enter' || key === '\n') && (editing || confirm)) action = 'K';
    if (key === 'ArrowLeft' && !editing) action = '<';
    if (key === 'ArrowRight' && !editing) action = '>';
    const index = widget.app.buttons.findIndex(b => b.action === action);
    if (index < 0) return false;
    pressWidget(index);
    return true;
  }
  if (!numericApp(widget.name)) {
    if (widget.name === 'find-me' && key === 'Escape' && confirming(widget.app.view().caption)) key = 'X';
    const action = widget.name === 'ledger' ? key.toLowerCase() : key.toUpperCase();
    const index = widget.app.buttons.findIndex(b => b.action === action);
    if (index < 0) return false;
    pressWidget(index);
    return true;
  }
  const command = key.toUpperCase();
  if (widget.name === 'calculator' && ['H', 'J', 'R'].includes(command)) {
    applyWidget(app => app.history(command === 'H' ? 'older' : command === 'J' ? 'newer' : 'recall'));
    return true;
  }
  if (command === 'Y' || command === 'V') {
    button(command === 'Y' ? 'copy-value' : 'paste-value').click();
    return true;
  }
  const action = numericKey(widget.name, key);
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
    const target = slot.card?.options.database ? 'the cartridge' : 'Device ' + slot.device;
    if (action === 'erase-history' && !confirm('Clear Calculator history on ' + target + '?')) return;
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
    if (active === widget) status.textContent = 'Copied.';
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
      (!numericApp(widget?.name) && contactInput.hidden) ||
      (event.target instanceof Element && event.target.closest('aside,header'))) return;
  event.preventDefault();
  applyWidget(app => app.paste(event.clipboardData!.getData('text/plain')));
});
document.addEventListener('copy', event => {
  if (device?.state.page !== 'Timer' || !event.clipboardData || window.getSelection()?.toString() ||
      (event.target instanceof Element && event.target.closest('aside,header'))) return;
  if (!widget || !copyAvailable(widget.name, widget.app.view().caption)) return;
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
  return device?.state.page === 'Notes' && editor.value !== device.state.note ||
    device?.state.page === 'Calendar' && !!calendar?.mode && calendar.mode < 5;
}

function discard() {
  return !dirty() || confirm('Discard unsaved edits?');
}

function feedback() {
  const size = new TextEncoder().encode(editor.value).length;
  const invalid = /[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(editor.value) || !editor.value.isWellFormed();
  editor.readOnly = loading || !device?.state.storage || lab.storage !== 'ready' ||
    !!(slot.card?.options.note && slot.card.options.readOnly);
  button('save').disabled = editor.readOnly || !dirty() || size === 0 || size > 512 || invalid;
  button('clear').disabled = editor.readOnly || (!device?.state.note && !editor.value);
  element('saved').textContent = size + ' / 512 bytes · ' + (editor.readOnly ? 'Read only' :
    size > 512 ? 'Too long' : invalid ? 'Invalid text' : dirty() ? size ? 'Unsaved' : 'Use Clear' : size ? 'Saved' : 'Empty note');
  const state = device?.state;
  const services = profile();
  const flags = powerFlags();
  if (state?.page !== 'Finder') finder?.leave();
  if (finder?.tick(!!protection?.guest || !!slot.card || !!(flags & (power.asleep | power.saving | power.sensorsOff))))
    resetFinderSelection();
  const link = finder?.view() ?? { state: 0, blocked: true };
  showPhone(link, loading || !device);
  findLab.update(!!link.mesh && !link.blocked && !!device, loading);
  if (state?.page === 'Finder') {
    const [caption, first, second] = finderLabels(link);
    element('finder-status').textContent = caption;
    const mesh = document.querySelector<HTMLButtonElement>('[data-setting=find-mesh]')!;
    mesh.hidden = link.blocked || (!(link.state % 16 === 3) && !link.mesh);
    mesh.textContent = link.mesh ? 'Disable LoRa' : 'Enable LoRa';
    mesh.setAttribute('aria-pressed', String(!!link.mesh));
    document.querySelector('[data-setting=find-first]')!.textContent = first;
    document.querySelector('[data-setting=find-second]')!.textContent = second;
  }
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
  lastMinute = currentTime();
  if (!loading) calendar?.tick(lastMinute);
  const agenda = !loading && state ? calendar?.view() : undefined;
  const time = !loading && state?.page === 'Clock' ? clock?.view() : undefined;
  if (time) showClock(time);
  else clockInput.hidden = true;
  if (state?.page === 'Calendar' && agenda) showCalendar(agenda);
  else calendarInput.hidden = true;
  reminder.hidden = !agenda?.reminder || !['Home', 'Status', 'About', 'Device'].includes(state!.page);
  const announcement = agenda?.reminder ? 'Reminder · ' + agenda.reminder.title + ' ' + agenda.reminder.stamp : '';
  if (reminder.textContent !== announcement) reminder.textContent = announcement;
  display?.update(loading ? undefined : state && { ...state, storage: state.storage && lab.storage === 'ready' }, timer, { ...services.masks, flags, finder: link }, widget, agenda, time);
}

function render(focus = false) {
  slot.setBusy(loading);
  resetKeyboard();
  const state = device?.state;
  const home = state?.page === 'Home';
  const name = state?.identity === 1 ? 'Rust' : 'TinyGo';
  for (const item of choices) {
    const active = !!state && item.dataset.engine === name.toLowerCase();
    item.setAttribute('aria-pressed', String(active));
    item.disabled = loading || active;
  }
  packageControls();
  menu[4].textContent = widget?.app.title ?? 'Timer';
  builds.hidden = !!widget;
  element('widget-releases').hidden = !widget;
  const ledger = widget?.name === 'ledger';
  const secureNote = widget?.name === 'secure-note';
  element('secure-note-help').hidden = !secureNote || state?.page !== 'Timer';
  const contacts = widget?.name === 'contacts' && state?.page === 'Timer';
  const showing = state?.page === 'Timer' ? widget : undefined;
  const field = showing && editField(showing.name, showing.app.view().caption);
  for (const id of ['pack', 'units', 'mesh', 'trail', 'find-me']) element(id + '-help').hidden = showing?.name !== id;
  fieldStatus();
  contactInput.hidden = !field;
  if (field) {
    contactInput.setAttribute('aria-label', showing?.app.title + ' · ' + field);
    contactInput.inputMode = field === 'Phone' ? 'tel' : 'text';
    contactInput.enterKeyHint = field === 'Name' ? 'next' : field === 'Find' ? 'search' : 'done';
  } else contactInput.value = '';
  element('contacts-help').hidden = !contacts;
  element('widget-actions').hidden = !numericApp(showing?.name);
  for (const part of element('widget-actions').querySelectorAll<HTMLElement>('div:first-child, [data-history], p'))
    part.hidden = showing?.name !== 'calculator';
  document.querySelector<HTMLButtonElement>('[data-widget=go]')!.hidden = widget?.name === 'find-me';
  const portable = widget?.name === 'calculator' && slot.card?.options.database;
  document.querySelector<HTMLButtonElement>('[data-history="erase-history"]')!.disabled = !!(portable && slot.card?.options.readOnly);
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
  element('page').textContent = state.page === 'Timer' && widget ? widget.app.title : state.page === 'Calendar' ? 'Organizer' : state.page;
  element('menu').hidden = !home;
  element('notes').hidden = state.page !== 'Notes';
  element('calendar-app').hidden = element('calendar-help').hidden = state.page !== 'Calendar';
  element('clock-app').hidden = element('clock-help').hidden = state.page !== 'Clock';
  element('timer-app').hidden = state.page !== 'Timer' || !!widget;
  element('widget-app').hidden = state.page !== 'Timer' || !widget;
  element('display-settings').hidden = state.page !== 'Settings';
  element('power-settings').hidden = state.page !== 'Power';
  element('finder-controls').hidden = state.page !== 'Finder';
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
    state.page === 'Calendar' ? 'Organizer · ' + (slot.card?.options.organizer ?
      slot.card.options.readOnly ? 'Read-only agenda. Eject to change the access mode.' : 'Portable agenda.' :
      'Device ' + slot.device + '.') + (protection ? ' 32 shared records. Encrypted at rest.' : ' 32 shared records. Use sample data only. Browser storage is unencrypted.') :
    state.page === 'Finder' ? 'Simulation only. Pair in Tasc Link · Nearby. Tap Enable LoRa or press M to try Tasc Find.' :
    state.page === 'Power' ? 'Auto saver starts at 10% or less when unplugged. Saver suspends sensor access.' :
    state.page === 'Device' ? 'Use Prev and Next to inspect all five groups. Virtual inputs and services are listed in Hardware lab.' :
    state.page === 'Timer' && widget ? widget.app.title + ' · ' + versions[widgetLanguage === 'go' ? 1 : 0].replace(' · ', ' ') +
      (secureNote ? ' · Protected slot on Device ' + slot.device + '.' :
        portable ? slot.card?.options.readOnly ? ' · Read-only history on cartridge.' : ' · SQLite history on cartridge.' :
        contacts && slot.card?.options.contacts ? slot.card.options.readOnly
          ? ' · Read-only contacts on cartridge.' : ' · SQLite on cartridge · Up to 64 contacts.' :
        widget.name === 'units' ? ' · Offline · No history.' :
        ['mesh', 'trail', 'find-me'].includes(widget.name) ? (fieldBus.active ? ' · Simulation only.' : ' · Enable Debug in Field lab.') :
        protection?.guest ? ' · Guest session only.' :
        widget.name === 'pack' && widget.app.persistent ? ' · SQLite on Device ' + slot.device + '.' :
        widget.app.persistent ? (contacts ? '. Up to 64 contacts saved in this browser.' :
        ledger ? '. Sample entries saved in this browser.' : '. Last 10 operations saved in this browser.') :
        '. Session only. Reload to reconnect storage.') :
    state.page === 'Timer' ? 'Timer · ' + (release === 'go' ? 'Go v2' : 'Rust v1') +
    (protection?.guest ? '. Guest progress lasts until this session ends.' : '. Auto-save stores private progress. Leaving Timer pauses it.') :
    state.storage && lab.storage === 'ready' ? name + ' Core · Device ' + slot.device +
      (slot.card?.options.note ? ' · Note on cartridge.' : ' · Local note.') :
    'Storage unavailable. Allow browser storage, then restart Core.';
  feedback();
  if (focus && (contactInput.hidden || document.activeElement !== contactInput) &&
      (calendarInput.hidden || document.activeElement !== calendarInput) &&
      (clockInput.hidden || document.activeElement !== clockInput))
    (home ? menu[state.selection] : state.page === 'Notes' ? editor : element('page')).focus({ preventScroll: true });
}

async function start(kind: CoreKind, appName: string | null = device?.state.page === 'Calendar' ? calendar?.active ?? 'organizer' : widget?.name ?? null,
  changedDeviceOrMedia = false) {
  if (loading || (!changedDeviceOrMedia && !discard())) return;
  suspend();
  if (changedDeviceOrMedia) {
    widget = undefined;
    clipboard = editor.value = calendarInput.value = contactInput.value = '';
    element('calendar-output').textContent = element('widget-output').textContent = '';
    element('widget-keys').replaceChildren();
    calendarInput.removeAttribute('aria-label');
    element('menu').hidden = element('notes').hidden = element('calendar-app').hidden = true;
    element('widget-app').hidden = element('timer-app').hidden = true;
    device = undefined;
  }
  guest = undefined;
  calendar = undefined;
  clock = undefined;
  finder = undefined;
  findLab.update(false);
  loading = true;
  status.textContent = 'Starting WebAssembly…';
  render();
  let storage: Store | undefined;
  try { storage = protection?.store ?? deviceStore(window.localStorage, slot.device); } catch { /* The Core reports unavailable storage. */ }
  try {
    if (!display) display = await connectDisplay(element('frame') as HTMLCanvasElement, editor, lab, storage);
    else if (changedDeviceOrMedia) display.bind(storage);
    store = protection ? protection.store : storageReady(storage) ? storage : undefined;
    if (slot.card && !store) throw Error('Storage unavailable. Eject this cartridge and restart Core.');
    device = await startCore(kind, slot.card && store ? slot.card.notes(store) : store);
    finder = createFinder(device);
    clock = openClock(device, store, () => profile().enabled.includes('gnss')
      ? samples(lab, Math.floor(Date.now() / 60000)).gnss?.fix ?? null : null);
    calendar = await organizer(device, store, clock, () => lab.storage === 'ready', undefined, slot.card);
    prefs = powerSettings(storage);
  } catch (error) {
    loading = false;
    if (slot.card) device = undefined;
    render();
    status.textContent = slot.card && error instanceof Error ? error.message + ' Eject to return to the device.' :
      'Could not start this Core. Check WebAssembly support and reload the page.';
    return;
  }
  loading = false;
  if (appName === 'finder') {
    nearby.open = true;
    return send('finder');
  }
  if (appName === 'clock') return send('alarms');
  if (appName && ['organizer','calendar','tasks','notifications','preferences'].includes(appName)) return send(appName);
  if (isWidgetName(appName)) return selectApp(appName, widgetLanguage);
  render();
}

function send(line: string) {
  if (!device || loading) return;
  if (finder && device.state.page === 'Finder' && line === 'find-mesh') {
    finder.toggleMesh();
    return render(true);
  }
  if (finder && device.state.page === 'Finder' && ['open', 'find-first', 'find-second'].includes(line)) {
    const second = line === 'open' ? !!device.state.selection : line === 'find-second';
    if (finder.local(second) === 'back') device.command('back');
    else resetFinderSelection();
    if (finder.view().state === 1) nearby.open = true;
    return render(true);
  }
  if (isWidgetName(line)) return void selectApp(line, widgetLanguage);
  if (device.state.page === 'Clock' && ['up', 'down', 'left', 'right', 'open'].includes(line))
    return clockAction(line);
  if (device.state.page === 'Calendar' && ['open','up','down','right','left','back'].includes(line))
    return calendarAction(line);
  const target = ['organizer','calendar','alarms','tasks','notifications','preferences'].includes(line) ? line : '';
  const settings = device.state.page === 'Settings';
  if (!discard()) return;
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
      !['Home', 'Settings', 'Power', 'Device', 'Finder', 'Sleep'].includes(device.state.page)) return;
  device.command(target ? 'calendar' : line, action => {
    if (action === 13 || action === 14) prefs.toggle(action, lab.storage === 'ready');
    else display?.adjust(action);
  });
  if (protection && device.state.page === 'Sleep') {
    loading = true;
    return void protection.lock();
  }
  if (device.state.page === 'Calendar') {
    calendar?.tick(currentTime());
    calendar?.enter(target || (settings ? 'preferences' : 'organizer'));
  }
  if (device.state.page === 'Clock') clock?.enter();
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
if (protection) button('secure-lock').onclick = () => {
  if (!discard()) return;
  suspend();
  loading = true;
  void protection.lock();
};
window.addEventListener('beforeunload', event => { if (!protection?.closing && dirty()) event.preventDefault(); });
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
  if (device?.state.page === 'Finder' && event.key.toLowerCase() === 'm') {
    event.preventDefault();
    return send('find-mesh');
  }
  if (widgetKey(event.key)) { event.preventDefault(); return; }
  const key = device && navigate(device.state.page, { source: 'keyboard', key: event.key });
  if (key) { event.preventDefault(); send(key); }
});
void start('rust', new URLSearchParams(location.search).get('app'));
