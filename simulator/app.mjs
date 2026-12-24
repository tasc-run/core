import { cartridges, homeItems, move, preferences, load, save, timer, durations, remaining, toggle, countdown } from './model.mjs';

const $ = id => document.getElementById(id);
let storage;
try { storage = window.localStorage; } catch { /* Continue in memory. */ }

const state = load(storage);
const themes = [$('theme'), $('appearance')];
let screen = 'Boot';
let position = 0;
let clock = timer();
let bootTimeout;

function persist() {
  const saved = save(storage, state);
  $('storage').textContent = saved ? 'Both cartridges share one note in this browser.' :
    'Browser storage unavailable. Changes last only until reload.';
  $('saved').textContent = saved ? 'Saved in this browser' : 'In memory only';
}

function appearance() {
  document.documentElement.dataset.theme = state.theme;
  themes.forEach(select => { select.value = state.theme; });
}

for (const select of themes) {
  for (const name of preferences) select.add(new Option(name[0].toUpperCase() + name.slice(1), name));
  select.onchange = () => {
    state.theme = select.value;
    appearance();
    persist();
  };
}

function selectCartridge(name) {
  state.cartridge = name;
  persist();
  show('Home', true, null);
}

const slots = document.querySelectorAll('[data-id]');
for (const button of slots) button.onclick = () => selectCartridge(button.dataset.id);

function highlight(index, focus) {
  position = index;
  for (const [i, button] of Array.from($('menu').children).entries()) {
    button.classList.toggle('highlight', position === i);
    if (i === position && focus && document.activeElement !== button) button.focus({ preventScroll: true });
  }
}

function show(name, focus = true, previous = screen) {
  clearTimeout(bootTimeout);
  screen = name;
  $('running').hidden = false;
  $('splash').hidden = true;
  $('page').textContent = screen;
  $('active').textContent = state.cartridge;
  for (const button of slots) button.setAttribute('aria-pressed', button.dataset.id === state.cartridge);
  for (const id of ['notes', 'clock', 'timer', 'settings']) $(id).hidden = screen.toLowerCase() !== id;

  const menu = $('menu');
  menu.replaceChildren();
  const items = screen === 'Home' ? homeItems(state.cartridge) : screen === 'Cartridges' ? Object.keys(cartridges) : [];
  for (const [i, label] of items.entries()) {
    const button = document.createElement('button');
    const prefix = document.createElement('span');
    prefix.textContent = String(i + 1).padStart(2, '0');
    prefix.setAttribute('aria-hidden', 'true');
    button.append(prefix, label);
    if (screen === 'Cartridges') button.setAttribute('aria-pressed', label === state.cartridge);
    button.onfocus = () => highlight(i, false);
    button.onclick = () => screen === 'Home' ? show(label) : selectCartridge(label);
    menu.append(button);
  }
  for (const id of ['up', 'down', 'open']) $(id).disabled = !items.length;
  $('back').disabled = screen === 'Home';
  if (items.length) {
    const target = screen === 'Cartridges' ? state.cartridge : previous;
    highlight(Math.max(0, items.indexOf(target)), focus);
  } else {
    ({ Notes: $('note'), Settings: $('appearance'), Clock: $('page'), Timer: $('toggle') })[screen].focus({ preventScroll: true });
  }
  tick();
}

function navigate(step) {
  const count = $('menu').childElementCount;
  if (count) highlight(move(position, step, count), true);
}

function boot() {
  screen = 'Boot';
  clock = timer();
  $('minutes').value = clock.minutes;
  $('running').hidden = true;
  $('splash').hidden = false;
  for (const id of ['up', 'down', 'open', 'back']) $(id).disabled = true;
  bootTimeout = setTimeout(() => show('Home', false), 850);
}

$('up').onclick = () => navigate(-1);
$('down').onclick = () => navigate(1);
$('open').onclick = () => $('menu').children[position]?.click();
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
  if (event.target !== document.body && !$('menu').contains(event.target)) return;
  const action = { ArrowUp: 'up', ArrowDown: 'down', Enter: 'open' }[event.key];
  if (action) {
    event.preventDefault();
    $(action).click();
  }
});

$('note').value = state.note;
$('note').oninput = () => {
  state.note = $('note').value;
  persist();
};

for (const minutes of durations) $('minutes').add(new Option(minutes + ' min', minutes));
$('minutes').onchange = $('reset').onclick = () => {
  clock = timer(Number($('minutes').value));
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
    $('minutes').disabled = running;
    $('toggle').textContent = running ? 'Pause' : left === 0 ? 'Again' : left < clock.minutes * 60_000 ? 'Resume' : 'Start';
  }
}

appearance();
if (storage) $('saved').textContent = 'Local note';
else persist();
boot();
setInterval(tick, 1000);
