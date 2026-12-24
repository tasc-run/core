import './core/scale.ts';
import { homeRows, layoutFor, layouts, loadTextSize, saveTextSize } from './caret.ts';
import {
  type App, type Cartridge, cartridges, isCartridge, homeItems, move, preferences,
  load, save, timer, durations, remaining, toggle, countdown,
} from './model.ts';
import { attachKeyboard, type MenuAction } from './keyboard.ts';
import { capabilities, showFeatures, storageReady } from './profile.ts';
import { attachLab, mounted, type LabState } from './lab.ts';

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.querySelector<T>('#' + id);
  if (!element) throw new Error('Missing simulator element ' + id);
  return element;
}

let storage: Storage | undefined;
try { storage = window.localStorage; } catch { /* Continue in memory. */ }

const state = load(storage);
const lab = attachLab(conditionsChanged, state.cartridge);
let ready = storageReady(storage);
let profile = capabilities(ready, undefined, undefined, lab);
let draft = false;
function refreshProfile() {
  profile = capabilities(ready, undefined, undefined, lab);
  showFeatures(profile);
  $('storage').textContent = !profile.enabled.includes('storage')
    ? 'Storage ' + (lab.storage === 'full' ? 'full' : 'unavailable') + '. Changes last only until reload.'
    : draft ? 'Storage restored. Edit your draft to save it.' : 'Both cartridges share one note in this browser.';
}
function storageUnavailable() {
  ready = false;
  refreshProfile();
}
const theme = $<HTMLSelectElement>('appearance');
const deviceSize = $<HTMLSelectElement>('device-size');
for (const { size } of layouts) deviceSize.add(new Option(size + ' px', String(size)));
function applySize(size: number) {
  const { title, caption, pitch, header, button, advance } = layoutFor(size);
  deviceSize.value = String(size);
  // Keep the 240 px panel geometry at every preview scale.
  const style = $('screen').style;
  const pixels = { size, title, caption, pitch, header, action: 310 - button, advance, row: homeRows(size).height };
  for (const [name, value] of Object.entries(pixels)) style.setProperty('--' + name, value / 2.4 + 'cqw');
}
applySize(loadTextSize(storage).size);
deviceSize.onchange = () => {
  const size = Number(deviceSize.value);
  applySize(size);
  const saved = profile.enabled.includes('storage') && saveTextSize(storage, size);
  if (!saved && lab.storage === 'ready') storageUnavailable();
  $('size-status').textContent = saved ? 'System uses your device theme.' : 'Text size not saved.';
};
const minutes = $<HTMLSelectElement>('minutes');
const note = $<HTMLTextAreaElement>('note');
const resetKeyboard = attachKeyboard(note, navigate);
const navigation = ['home', 'back'].map(id => $<HTMLButtonElement>(id));
type Page = App | 'Home';
let screen: Page | 'Boot' = 'Boot';
let position = 0;
let clock = timer();
let bootTimeout: number | undefined;
let refreshTimeout: number | undefined;

function persist(edit = false) {
  // Restoring storage must never commit a temporary note as a side effect
  // of changing a preference or switching cartridges.
  if (draft && !edit) return;
  const canWrite = profile.enabled.includes('storage');
  const saved = canWrite && save(storage, state);
  if (canWrite && !saved) storageUnavailable();
  if (edit && draft !== !saved) {
    draft = !saved;
    refreshProfile();
  }
  $('saved').textContent = saved ? 'Saved in browser' : 'In memory only';
}

for (const name of preferences) theme.add(new Option(name[0].toUpperCase() + name.slice(1), name));
theme.value = state.theme;
document.documentElement.dataset.theme = state.theme;
theme.onchange = () => {
  state.theme = preferences[theme.selectedIndex];
  document.documentElement.dataset.theme = state.theme;
  persist();
};

function selectCartridge(name: Cartridge) {
  state.cartridge = name;
  lab.insert(name);
  persist();
  show('Home', true, null);
}

const slots = document.querySelectorAll<HTMLButtonElement>('[data-id]');
for (const button of slots) {
  const id = button.dataset.id;
  if (isCartridge(id)) button.onclick = () => selectCartridge(id);
}

function highlight(index: number, focus: boolean) {
  position = index;
  for (const [i, button] of $('menu').querySelectorAll('button').entries()) {
    button.classList.toggle('highlight', position === i);
    if (i === position && focus && document.activeElement !== button) button.focus({ preventScroll: true });
  }
}

function conditionsChanged(previous: LabState) {
  clearTimeout(refreshTimeout);
  if (previous.storage !== lab.storage && lab.storage === 'ready') ready = storageReady(storage);
  refreshProfile();
  const swapped = previous.cartridge !== lab.cartridge;
  const timerChanged = previous.timer !== lab.timer;
  if ((swapped || !lab.timer) && clock.end !== null) {
    clock = { ...clock, left: remaining(clock, Date.now()), end: null };
  }
  if (screen !== 'Boot' && (swapped || (timerChanged && (screen === 'Home' || screen === 'Timer')))) {
    render('Home', false, null);
  }
}

function show(name: Page, focus = true, previous: typeof screen | null = screen) {
  clearTimeout(refreshTimeout);
  if (!lab.latency) return render(name, focus, previous);
  refreshTimeout = window.setTimeout(() => render(name, focus, previous), lab.latency);
}

function render(name: Page, focus: boolean, previous: typeof screen | null) {
  resetKeyboard();
  clearTimeout(bootTimeout);
  screen = name;
  $('running').hidden = false;
  $('splash').hidden = true;
  $('page').textContent = screen;
  const current = mounted(lab);
  $('active').textContent = current ?? 'Empty slot';
  for (const button of slots) button.setAttribute('aria-pressed', String(button.dataset.id === current));
  for (const id of ['notes', 'clock', 'timer', 'settings']) $(id).hidden = screen.toLowerCase() !== id;

  const menu = $('menu');
  menu.replaceChildren();
  const items: (App | Cartridge)[] = screen === 'Home' ? (current ? homeItems(current) : ['Cartridges', 'Settings'])
    : screen === 'Cartridges' ? Object.keys(cartridges).filter(isCartridge) : [];
  for (const [i, label] of items.entries()) {
    const button = document.createElement('button');
    button.textContent = label;
    if (!isCartridge(label)) {
      const check = profile.app(label);
      button.disabled = !check.compatible;
      if (!check.compatible) {
        button.textContent += ' · disabled';
        button.title = 'Needs ' + check.missing.join(', ');
      }
    }
    if (screen === 'Cartridges') button.setAttribute('aria-pressed', String(label === current));
    button.onfocus = () => highlight(i, false);
    button.onclick = () => isCartridge(label) ? selectCartridge(label) : show(label);
    menu.append(button);
  }
  for (const button of navigation) button.disabled = screen === 'Home';
  if (screen === 'Home' || screen === 'Cartridges') {
    const target = screen === 'Cartridges' ? current : previous;
    let index = Math.max(0, items.findIndex(label => label === target));
    if (menu.querySelectorAll('button')[index].disabled)
      index = [...menu.querySelectorAll('button')].findIndex(button => !button.disabled);
    highlight(index, focus);
  } else {
    ({ Notes: note, Settings: $('appearance'), Clock: $('page'), Timer: $('toggle') })[screen].focus({ preventScroll: true });
  }
  tick();
}

function navigate(action: MenuAction) {
  if (screen === 'Boot') return;
  if (action === 'open') return $('menu').querySelectorAll('button')[position]?.click();
  const items = $('menu').querySelectorAll('button');
  let index = position;
  for (let i = 0; i < items.length; i++) {
    index = move(index, action === 'up' ? -1 : 1, items.length);
    if (!items[index].disabled) return highlight(index, true);
  }
}

function boot() {
  clearTimeout(bootTimeout);
  clearTimeout(refreshTimeout);
  screen = 'Boot';
  clock = timer();
  minutes.value = String(clock.minutes);
  $('running').hidden = true;
  $('splash').hidden = false;
  for (const button of navigation) button.disabled = true;
  bootTimeout = window.setTimeout(() => render('Home', false, null), 850);
}

$('home').onclick = $('back').onclick = () => show('Home');
$('restart').onclick = boot;

document.addEventListener('keydown', event => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    show('Home');
    return;
  }
  if (screen === 'Boot' || !$('menu').childElementCount) return;
  if (!(event.target instanceof Node)) return;
  if (event.target !== document.body && !$('menu').contains(event.target)) return;
  const action = new Map<string, MenuAction>([['ArrowUp','up'], ['ArrowDown','down'], ['Enter','open']]).get(event.key);
  if (action) {
    event.preventDefault();
    navigate(action);
  }
});

note.value = state.note;
note.oninput = () => {
  state.note = note.value;
  persist(true);
};

for (const duration of durations) minutes.add(new Option(duration + ' min', String(duration)));
minutes.onchange = $('reset').onclick = () => {
  clock = timer(Number(minutes.value));
  tick();
};
$('toggle').onclick = () => {
  clock = toggle(clock, Date.now());
  tick();
};

const date = new Intl.DateTimeFormat('en-GB', { weekday: 'long', month: 'long', day: 'numeric' });
const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
$('zone').textContent = date.resolvedOptions().timeZone;

function tick() {
  const now = new Date();
  const left = remaining(clock, now.getTime());
  const running = clock.end !== null && left > 0;
  const timerActive = clock.end !== null && screen !== 'Timer';
  $('time').textContent = timerActive ? (left ? 'Timer ' + countdown(left) : 'Time up') : time.format(now).slice(0, 5);
  if (screen === 'Clock') {
    $('wall').textContent = time.format(now);
    $('date').textContent = date.format(now);
  }
  if (screen === 'Timer') {
    $('remaining').textContent = countdown(left);
    minutes.disabled = running;
    $('toggle').textContent = running ? 'Pause' : left === 0 ? 'Again' : left < clock.minutes * 60_000 ? 'Resume' : 'Start';
  }
}

refreshProfile();
$('saved').textContent = profile.enabled.includes('storage') ? 'Local note' : 'In memory only';
boot();
setInterval(tick, 1000);
