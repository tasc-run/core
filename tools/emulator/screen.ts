// SPDX-License-Identifier: MPL-2.0
import { devices, isDevice, type Device as DeviceId } from '../../simulator/devices.ts';
import { caretAt, launcherRows, layoutFor } from '../../simulator/caret.ts';

import { findPanel } from '../../simulator/find-panel.ts';
import { phonePanel, type FinderView } from '../../simulator/finder.ts';
import { clockHit, navigate, settingsHit } from '../../simulator/input.ts';
import { confirming, copyAvailable, editField, numericApp, numericKey, textApp } from '../../simulator/widget-input.ts';
import type { MountOptions, MediaFile } from '../../simulator/media.ts';

const protectedMode = document.body.hasAttribute('data-protected');
const cartCode = document.querySelector<HTMLInputElement>('#cart-code')!;
let session = '';
let guest = false;
type Core = 'rust' | 'tinygo';
type Cartridge = {
  exists?: boolean;
  id: string; generation: number; mounted: boolean; options: MountOptions | null; calculatorBytes: number; contactsBytes: number;
  apps: string[]; files: (Omit<MediaFile, 'data'> & { size: number })[]; error?: string;
};
type App = { id: string; revision: number; requested: string[]; events?: boolean };
type Features = { requires: string[]; optional: string[] };
type Inspection = App & Features & { digest: string; bytes: number };
type GuestUI = { title: string; caption: string; value: string; focus: number; columns: number; actions: string };
type Agenda = {
  count: number; slot: number; mode: number; due: number; now: number; offset: number;
  manual: boolean; field: number; editingManual: boolean; gps: boolean; error: boolean;
};
type Device = {
  unit: DeviceId;
  cartridge: Cartridge;
  calendar: Agenda;
  launcher?: string;
  core: Core;
  device: { model: string; id: string; supported: string[]; enabled: string[] };
  package: App | null;
  event?: { id: string; access: 'write' | 'read'; error: boolean } & (
    { ui: GuestUI; running: false } | { ui?: undefined; remaining: number; duration: number; running: boolean }
  );
  apps: (App & Features & { active: boolean; bundled: boolean })[];
  access: 'read' | 'write';
};
type Display = { size: number; theme: 'system' | 'light' | 'dark'; saved: boolean };
type Runtime = { page: string; selection: number; power: number; ready: number; saved: boolean };
type Frame = Device & { finder: FinderView; clipboard?: string; runtime: Runtime; display: Display; pixels: string; boot: string[]; output: string[]; revision: string; note?: string };
const shortcutNames = new Map([['notes-rust', 'Rust'], ['notes-go', 'Go']]);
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
const serial = document.querySelector<HTMLDetailsElement>('#serial')!;
const cartLab = document.querySelector<HTMLDetailsElement>('#cartridge-lab')!;
const cartOptions = document.querySelector<HTMLFieldSetElement>('#cart-options')!;
const choices = {
  apps: document.querySelector<HTMLInputElement>('#cart-apps')!,
  note: document.querySelector<HTMLInputElement>('#cart-note')!,
  organizer: document.querySelector<HTMLInputElement>('#cart-organizer')!,
  contacts: document.querySelector<HTMLInputElement>('#cart-contacts')!,
  database: document.querySelector<HTMLInputElement>('#cart-database')!,
  readOnly: document.querySelector<HTMLInputElement>('#cart-read-only')!,
};
const cartMount = document.querySelector<HTMLButtonElement>('#cart-mount')!;
const cartEject = document.querySelector<HTMLButtonElement>('#cart-eject')!;
const openCalculator = document.querySelector<HTMLButtonElement>('#cart-calculator')!;
const downloadDatabase = document.querySelector<HTMLButtonElement>('#cart-download-database')!;
const openContacts = document.querySelector<HTMLButtonElement>('#cart-open-contacts')!;
const downloadContacts = document.querySelector<HTMLButtonElement>('#cart-download-contacts')!;
const cartImport = document.querySelector<HTMLButtonElement>('#cart-import')!;
const cartExport = document.querySelector<HTMLButtonElement>('#cart-export')!;
const cartSource = document.querySelector<HTMLInputElement>('#cart-source')!;
const cartFiles = document.querySelector<HTMLUListElement>('#cart-files')!;
const cartResult = document.querySelector<HTMLOutputElement>('#cart-result')!;
const manager = document.querySelector<HTMLDialogElement>('#manager')!;
const managerStatus = document.querySelector<HTMLElement>('#manager-status')!;
const openManager = document.querySelector<HTMLButtonElement>('#open-manager')!;
const choose = document.querySelector<HTMLButtonElement>('#choose-package')!;
const file = document.querySelector<HTMLInputElement>('#package-file')!;
const preview = document.querySelector<HTMLElement>('#package-preview')!;
const apply = document.querySelector<HTMLButtonElement>('#apply-package')!;
const installed = document.querySelector<HTMLUListElement>('#installed')!;
const shortcuts = document.querySelector<HTMLElement>('#shortcuts')!;
const access = document.querySelector<HTMLElement>('#access')!;
const notes = document.querySelector<HTMLButtonElement>('[data-key=notes]')!;
const homeItems = ['Status', 'About', 'Notes', 'Settings', 'Timer', 'Organizer'];
const organizerApps = new Set(['calendar', 'clock', 'tasks']);
const organizerNav = document.querySelector<HTMLElement>('#organizer-nav')!;
const calendarInput = document.querySelector<HTMLInputElement>('#calendar-input')!;
const clockInput = document.querySelector<HTMLInputElement>('#clock-input')!;
const agendaStatus = document.querySelector<HTMLOutputElement>('#agenda-status')!;
const reminder = document.querySelector<HTMLButtonElement>('#reminder')!;
const calendarKeys = document.querySelector<HTMLElement>('#calendar-keys')!;
const clockKeys = document.querySelector<HTMLElement>('#clock-keys')!;
const dataAccess = document.querySelector<HTMLButtonElement>('#data-access')!;
const contactInput = document.querySelector<HTMLInputElement>('#contact-input')!;
const timerAccess = document.querySelector<HTMLButtonElement>('#timer-access')!;
const buttons = [...document.querySelectorAll<HTMLButtonElement>('main [data-key]')];
const selectors = buttons.filter(button => button.hasAttribute('aria-pressed'));
const encoder = new TextEncoder();
const dark = matchMedia('(prefers-color-scheme: dark)');
const invalidText = /[\x00-\x09\x0b-\x1f\x7f-\x9f\ud800-\udfff]/u;
let active: Device | undefined;
let mediaState: Pick<Device, 'unit' | 'cartridge'> | undefined;
let candidate: { action: 'install' | 'update'; info: Inspection; bytes: ArrayBuffer } | undefined;
let busy = false;
let transaction = Promise.resolve();
let refreshMinute = Math.floor(Date.now() / 60000);
let saved = '';
let revision = '';
let home = false;
let selection = 0;
let splash = false;
let page = 'Home';
let finderState = 0;
const nearby = document.getElementById('nearby-lab') as HTMLDetailsElement;
const findLab = findPanel(document.getElementById('find-lab') as HTMLDetailsElement, async (_, flags, age, hops) => {
  if (busy || !active || guest) return 0;
  const response = await fetch('/find-route', {
    method: 'POST', headers: { 'X-Tasc-Console': '1', 'X-Tasc-Session': session, 'X-Tasc-Revision': revision, 'Content-Type': 'text/plain' },
    body: [flags, age, hops].join(' '), signal: AbortSignal.timeout(5000),
  });
  const result = await response.text();
  if (!response.ok || !/^[0-7]$/.test(result)) throw Error('Find route unavailable');
  return +result;
});
const showPhone = phonePanel(nearby, (action, phone) => {
  if (!busy && active && !guest && !dirty()) void send('link-' + action + '-' + phone);
});
let display: Display;
let displayed = '';
let previewTimer: number | undefined;
let previewVersion = 0;
let pendingPreview = Promise.resolve();

function dirty() {
  return !editor.hidden && note.value !== saved;
}

function updateEditor() {
  const bytes = encoder.encode(note.value).length;
  document.querySelector('#counter')!.textContent = bytes + ' / 512 bytes';
  const invalid = invalidText.test(note.value);
  const portable = active?.cartridge.options?.note;
  note.readOnly = busy || !active?.package || active.access !== 'write' || !!(portable && active?.cartridge.options?.readOnly);
  save.disabled = note.readOnly || !dirty() || bytes === 0 || bytes > 512 || invalid;
  clear.disabled = note.readOnly || (!saved && !note.value);
  if (!active) feedback.textContent = 'Access unconfirmed';
  else if (active.access === 'read' || (portable && active.cartridge.options?.readOnly)) feedback.textContent = 'Read only';
  else if (bytes > 512) feedback.textContent = 'Note too long';
  else if (invalid) feedback.textContent = 'Remove invalid characters';
  else if (dirty()) feedback.textContent = bytes ? 'Unsaved changes' : 'Use Clear to delete';
  else feedback.textContent = saved ? portable ? 'Saved on cartridge' : 'Saved on device' : 'Empty note';
}

function cancelPreview() {
  window.clearTimeout(previewTimer);
  ++previewVersion;
}

// Keep one UART transaction in flight. Editing never persists a note and a
// delayed response may not redraw over a new selection, command or Core.
function schedulePreview() {
  cancelPreview();
  if (busy || !active || editor.hidden) return;
  const version = previewVersion;
  const text = note.value;
  if (invalidText.test(text) || encoder.encode(text).length > 512) return;
  const payload = {
    size: display.size, text,
    start: encoder.encode(text.slice(0, note.selectionStart)).length,
    end: encoder.encode(text.slice(0, note.selectionEnd)).length,
  };
  previewTimer = window.setTimeout(() => {
    pendingPreview = pendingPreview.then(async () => {
      if (version !== previewVersion) return;
      try {
        const response = await fetch('/input/preview', {
          method: 'POST',
          headers: { 'X-Tasc-Console': '1', 'X-Tasc-Session': session, 'X-Tasc-Revision': revision, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload), signal: AbortSignal.timeout(20000),
        });
        if (version !== previewVersion) return;
        if (response.status === 403 || response.status === 412) {
          active = undefined;
          updateControls();
          state.textContent = 'Device or access changed. Keep a copy of edits and press Home.';
          return;
        }
        if (!response.ok) throw new Error('Preview unavailable');
        const frame: Frame = await response.json();
        if (version === previewVersion && frame.revision === revision) {
          draw(frame.pixels);
        }
      } catch {
        if (version !== previewVersion) return;
        feedback.textContent = 'Display unavailable. Edits remain in the editor.';
      }
    });
  }, 80);
}

note.addEventListener('input', () => { updateEditor(); schedulePreview(); });
note.addEventListener('selectionchange', schedulePreview);
window.addEventListener('beforeunload', event => {
  if (dirty()) event.preventDefault();
});

function draw(hex: string) {
  const image = ctx.createImageData(canvas.width, canvas.height);
  if (hex.length * 4 !== canvas.width * canvas.height) throw new Error('Bad frame');
  const slate = [48, 54, 56, 255];
  const ivory = [247, 246, 239, 255];
  // The firmware already inverts the framebuffer for explicit dark mode.
  const [ink, paper] = display.theme === 'system' && dark.matches ? [ivory, slate] : [slate, ivory];
  let offset = 0;
  for (const digit of hex) {
    const value = Number.parseInt(digit, 16);
    for (let mask = 8; mask; mask >>= 1) {
      image.data.set(value & mask ? ink : paper, offset);
      offset += 4;
    }
  }
  ctx.putImageData(image, 0, 0);
  displayed = hex;
}
dark.addEventListener('change', () => { if (displayed) draw(displayed); });

function clearPreview() {
  candidate = undefined;
  file.value = '';
  preview.hidden = true;
  preview.querySelector('details')!.open = false;
}

const featureNames: Record<string, string> = { wifi: 'Wi-Fi', bluetooth: 'Bluetooth', gnss: 'GNSS', lora: 'LoRa', imu: 'IMU' };
function featureName(name: string) {
  return featureNames[name] ?? name;
}

function missingFeatures(required: string[], enabled: string[]) {
  return required.filter(name => !enabled.includes(name)).map(featureName);
}

function renderProfile({ model, id, supported, enabled }: Device['device']) {
  const label = document.querySelector<HTMLElement>('#device-model')!;
  label.textContent = model;
  label.title = id;
  document.querySelector('#device-enabled')!.textContent = enabled.map(featureName).join(', ') || 'None';
  document.querySelector('#device-unavailable')!.textContent = missingFeatures(supported, enabled).join(', ') || 'None';
  document.querySelector<HTMLElement>('#device-profile')!.hidden = false;
}

function renderApps({ package: pkg, apps, device, event, launcher }: Device) {
  const guest = apps.find(app => app.events && app.id === event?.id);
  const ui = event?.ui;
  const current = guest ?? pkg;
  document.querySelector('[data-key=timer]')!.textContent = launcher || ui?.title || 'Timer';
  document.querySelector('#current-app')!.textContent = current
    ? (ui?.title ?? current.id) + ' · rev ' + current.revision : apps.length ? 'No active app' : 'No apps installed';
  document.querySelector<HTMLElement>('#timer-controls')!.hidden = !event || !!ui;
  document.querySelector<HTMLElement>('#guest-ui')!.hidden = !ui;
  document.querySelector<HTMLElement>('#guest-actions')!.hidden = !ui || !guest?.requested.includes('write');
  const field = ui && editField(guest?.id, ui.caption);
  contactInput.hidden = !field;
  if (field) {
    contactInput.style.top = layoutFor(display.size).header / canvas.height * 100 + '%';
    contactInput.inputMode = field === 'Phone' ? 'tel' : 'text';
    contactInput.enterKeyHint = field === 'Name' ? 'next' : field === 'Find' ? 'search' : 'done';
    contactInput.setAttribute('aria-label', ui!.title + ' · ' + field);
  } else contactInput.value = '';
  if (ui) {
    document.querySelector<HTMLElement>('#calculator-actions')!.hidden = guest?.id !== 'calculator';
    document.querySelector<HTMLElement>('#ledger-help')!.hidden = guest?.id !== 'ledger';
    document.querySelector<HTMLElement>('#contacts-help')!.hidden = guest?.id !== 'contacts';
    document.querySelector<HTMLElement>('#pack-help')!.hidden = guest?.id !== 'pack';
    dataAccess.textContent = portableDatabase() && active?.cartridge.options?.readOnly ? 'Read-only cartridge'
      : event.access === 'write' ? 'Disable saving' : 'Enable saving';
    document.querySelector('#guest-caption')!.textContent = ui.caption;
    document.querySelector('#guest-value')!.textContent = ui.value;
    document.querySelector('#guest-focus')!.textContent = event.error ? 'Input failed' : 'Selected ' + ui.actions[ui.focus];
  } else if (guest && event && !event.ui) {
    document.querySelector('#countdown')!.textContent = Math.floor(event.remaining / 60) + ':' +
      String(event.remaining % 60).padStart(2, '0') + (event.running ? ' · Running' : ' · Paused') +
      (event.error ? ' · Not saved' : '');
    timerAccess.textContent = event.access === 'write' ? 'Disable auto-save' : 'Enable auto-save';
    timerAccess.disabled = !guest.requested.includes('write');
  }
  document.querySelector('#app-hint')!.textContent = !pkg
    ? 'Open App Manager and choose a trusted .tasc file to install Notes.'
    : pkg.requested.includes('write') ? 'Each app has its own access to the shared note.'
    : 'This package only requests read access to the shared note.';
  const hints: Record<string, string> = {
    contacts: 'Browse with Left and Right. Tap a field to type. Press Ctrl or ⌘ + C to copy the selected number.',
    pack: 'Tap the item field to type. Ctrl or ⌘ + C copies the selected item. Use Ctrl or ⌘ + V to paste into a draft.',
    units: 'Choose km (K), kg (W), temperature (T), litres (L) or metres (M). S swaps direction. Use Ctrl or ⌘ + C or V to copy or paste a number.',
    trail: 'Choose a sample in Hardware lab · GPS. Press R to refresh, L for latitude and O for longitude.',
    mesh: 'M selects Meshtastic and C selects MeshCore. R reads or pages through the latest message. N starts a draft. Enter reviews it and S sends only after review. Esc goes back. S in the inbox checks transmission status.',
    'find-me': 'Test with a simulated GPS fix only. M selects Meshtastic and C selects MeshCore. L and O show latitude and longitude. K prepares a location message, S confirms, X cancels and R checks status. Never rely on this test for an emergency.',
  };
  if (event) document.querySelector('#app-hint')!.textContent = ui
    ? hints[event.id] ?? 'Tap a key, type its shortcut or move with the arrows and press Enter. Press Escape to return Home.'
    : 'Up and Down change the preset. Enter starts or pauses. Auto-save stores private progress on this device.';
  access.hidden = !pkg || !!event;
  const bundled = apps.filter(app => app.bundled);
  accessLabel.textContent = (pkg && bundled.some(app => app.active) && shortcutNames.get(pkg.id) || 'Note') + ' access';
  for (const button of shortcuts.querySelectorAll('button')) {
    const app = bundled.find(app => app.id === 'notes-' + button.dataset.key!.slice(4));
    button.hidden = !app;
    button.toggleAttribute('data-incompatible', Boolean(app && missingFeatures(app.requires, device.enabled).length));
  }
  shortcuts.hidden = !!event || !shortcuts.querySelector('button:not([hidden])');
  document.querySelector('#app-count')!.textContent = apps.length + ' / 8 slots';
  installed.replaceChildren();
  for (const app of apps) {
    const missing = missingFeatures(app.requires, device.enabled);
    const row = document.createElement('li');
    const current = event ? event.id === app.id : app.active;
    row.dataset.active = String(current);
    const label = document.createElement('span');
    label.textContent = app.id;
    const meta = document.createElement('small');
    meta.textContent = app.revision ? 'Rev ' + app.revision + (current ? ' · Active' : '') : 'Unreadable';
    if (missing.length) meta.textContent += ' · Requires unavailable features: ' + missing.join(', ');
    label.append(meta);
    row.append(label);
    for (const action of current || !app.revision ? ['remove'] : ['launch', 'remove']) {
      const button = document.createElement('button');
      button.dataset[action] = app.id;
      if (action === 'launch' && missing.length) button.dataset.incompatible = 'true';
      button.textContent = action === 'launch' ? 'Launch' : 'Remove';
      button.setAttribute('aria-label', button.textContent + ' ' + app.id);
      button.addEventListener('click', () => send(action, app.id));
      row.append(button);
    }
    installed.append(row);
  }
}

// Transparent targets follow the native framebuffer in logical pixels.
function target(group: HTMLElement, x: number, y: number, width: number, height: number) {
  const button = document.createElement('button');
  button.style.left = x / canvas.width * 100 + '%';
  button.style.top = y / canvas.height * 100 + '%';
  button.style.width = width / canvas.width * 100 + '%';
  button.style.height = height / canvas.height * 100 + '%';
  group.append(button);
  return button;
}

const softKeys = ['org-left', 'open', 'org-right'];
for (const [i, command] of softKeys.entries()) {
  const button = target(calendarKeys, i * 80, 270, 80, 50);
  button.dataset.calendar = command;
  button.textContent = ['Left soft key', 'Center soft key', 'Right soft key'][i];
  button.onclick = () => agendaAction(command);
}
for (const button of organizerNav.querySelectorAll<HTMLButtonElement>('[data-nav]'))
  button.onclick = () => agendaAction(button.dataset.nav!);
const clockButtons = [
  [0, 60, 240, 40, 'Change time source'], [0, 100, 120, 40, 'Decrease UTC offset'],
  [120, 100, 120, 40, 'Increase UTC offset'], [0, 140, 240, 40, 'Set date'], [0, 180, 240, 40, 'Set time'],
  [0, 258, 80, 53, 'Cancel'], [80, 258, 80, 53, 'Backspace'], [160, 258, 80, 53, 'Save'],
] as const;
const clockControls = clockButtons.map(([x, y, width, height, label]) => {
  const button = target(clockKeys, x, y, width, height);
  const action = clockHit(x + width / 2, y + height / 2)!;
  button.textContent = label;
  button.dataset.clock = action;
  button.onclick = () => agendaAction(action);
  return button;
});
reminder.onclick = () => send('notifications');

function renderAgenda(a: Agenda) {
  const calendar = page === 'Calendar', clock = page === 'Clock';
  organizerNav.hidden = !calendar;
  reminder.hidden = !a.due || !['Home', 'Status', 'About', 'Device'].includes(page);
  calendarKeys.hidden = !calendar;
  clockKeys.hidden = !clock;
  calendarInput.hidden = !calendar || (a.mode !== 1 && a.mode !== 2);
  clockInput.hidden = !clock || !a.editingManual || (a.field !== 2 && a.field !== 3);
  const local = a.now ? new Date((a.now + a.offset) * 60000).toISOString().slice(0, 16).replace('T', ' ') : 'Clock not set';
  document.querySelector('#gps-status')!.textContent = [a.gps ? 'Simulated fix' : 'No active fix',
    a.manual ? 'Manual' : 'GPS auto', local].join(' · ');
  agendaStatus.hidden = !calendar && !clock && reminder.hidden;
  document.querySelector<HTMLElement>('#navigation-help')!.hidden = calendar || clock;
  if (!calendar && !clock) {
    agendaStatus.textContent = reminder.hidden ? '' : 'Reminder due. Tap the banner to open notifications.';
    return;
  }
  shortcuts.hidden = access.hidden = true;
  document.querySelector('#current-app')!.textContent = calendar ? 'Organizer' : 'Date & time';
  const hint = document.querySelector('#app-hint')!;
  const status = a.error ? ' · Check the device message' : '';
  if (calendar) {
    const field = a.mode === 1 ? 'Text' : a.mode === 2 ? 'Digits' : 'Organizer';
    hint.textContent = 'Use the arrows to navigate. Tap a bottom key or press F1, Enter or F2. Tap a field to type. Esc goes back. ' +
      (active?.cartridge.options?.apps ? 'Calendar, Clock and Tasks run from the cartridge.' : 'Install Calendar, Clock and Tasks in App Manager.') +
      ' Manage access in Settings → Preferences.';
    agendaStatus.textContent = [field, local].join(' · ') + (a.due ? ' · Reminder due' : '') + status;
    const top = Math.max(44, layoutFor(display.size).header) / canvas.height * 100;
    calendarInput.style.top = top + '%';
    calendarInput.style.height = 270 / canvas.height * 100 - top + '%';
    calendarInput.inputMode = a.mode === 1 ? 'text' : 'numeric';
    calendarInput.enterKeyHint = 'next';
    calendarInput.setAttribute('aria-label', 'Organizer · ' + field);
  } else {
    const field = ['Source', 'Time zone', 'Date', 'Time', 'Save'][a.field];
    hint.textContent = 'GPS auto uses the host clock and a simulated fix from Hardware lab. Without a known fix the offset is a fallback. Adjust it in 15-minute steps. In Manual, enter YYYYMMDD and HHMM. Save changes only the device clock.';
    agendaStatus.textContent = [field, a.editingManual ? 'Manual' : 'GPS auto', 'Saved clock ' + local].join(' · ') + status;
    clockInput.style.top = (a.field === 2 ? 140 : 180) / canvas.height * 100 + '%';
    clockInput.style.height = '12.5%';
    clockInput.setAttribute('aria-label', 'Clock · ' + field);
    clockInput.enterKeyHint = 'next';
    for (const button of clockControls) {
      const command = button.dataset.clock;
      button.hidden = command === 'clk-bk' && clockInput.hidden;
      button.disabled = !a.editingManual && (command === 'clk-date' || command === 'clk-time');
      if (command === 'clk-source') button.setAttribute('aria-pressed', String(!a.editingManual));
    }
  }
}

function mountOptions(): MountOptions {
  return { apps: choices.apps.checked, note: choices.note.checked, organizer: choices.organizer.checked,
    database: choices.database.checked, contacts: choices.contacts.checked, readOnly: choices.readOnly.checked };
}

function portableDatabase() {
  const options = active?.cartridge.options;
  return active?.event?.id === 'calculator' ? options?.database : active?.event?.id === 'contacts' && options?.contacts;
}

function renderCartridge({ cartridge: media, unit }: Pick<Device, 'unit' | 'cartridge'>) {
  const previous = mediaState?.cartridge;
  mediaState = { cartridge: media, unit };
  const options = media.options;
  document.querySelector('#cart-state')!.textContent = media.error ? 'Check media'
    : media.mounted ? 'Device ' + unit + (options?.readOnly ? ' · Read only' : ' · Inserted') : 'Ejected';
  document.querySelector('#cart-info')!.textContent = media.error ||
    (protectedMode && !media.mounted ? 'Protected cartridge · Locked' :
      media.id.slice(0, 8) + ' · Revision ' + media.generation + ' · ' + media.apps.join(', '));
  document.querySelector<HTMLElement>('#cart-protection')!.hidden = !protectedMode || media.mounted;
  document.querySelector<HTMLButtonElement>('#generate-cart')!.hidden = guest || !!media.exists;
  cartMount.textContent = protectedMode && media.exists ? 'Unlock cartridge' : 'Insert cartridge';
  if (guest && !media.exists && !media.mounted) document.querySelector('#cart-info')!.textContent =
    'Import an encrypted cartridge with its recovery code to get started.';
  if (options) {
    for (const key of Object.keys(choices) as (keyof MountOptions)[]) choices[key].checked = !!options[key];
  }
  cartMount.hidden = media.mounted;
  cartEject.hidden = !media.mounted;
  for (const [id, key, title, size, open, download] of [
    ['calculator', 'database', 'Calculator', media.calculatorBytes, openCalculator, downloadDatabase],
    ['contacts', 'contacts', 'Contacts', media.contactsBytes, openContacts, downloadContacts],
  ] as const) {
    document.querySelector<HTMLElement>('#cart-' + key + '-controls')!.hidden = !options?.[key];
    const installed = active?.apps.some(app => app.id === id && app.events);
    const description = size ? 'SQLite · ' + size.toLocaleString() + ' bytes' : 'New database';
    document.querySelector('#cart-' + key + '-status')!.textContent = !installed
      ? 'Eject and install ' + title + ' on this device in App Manager. The cartridge keeps its data.'
      : description + ' on cartridge. ' + (options?.readOnly ? 'Read only.' :
          active?.event?.id === id && active.event.access === 'write' ? 'Saving enabled until ejection.' :
            'Open ' + title + ' and choose Enable saving to make changes.');
    open.hidden = !installed;
    download.hidden = protectedMode || !size;
  }
  document.querySelector<HTMLElement>('#cart-open')!.hidden = !options?.apps;
  document.querySelector<HTMLElement>('#cart-transfer')!.hidden = media.mounted;
  document.querySelector('#cart-help')!.textContent = media.mounted
    ? (options?.apps ? 'Open apps directly from the cartridge. ' : 'Open installed apps on this device. ') +
      'Eject before switching device, restarting or installing a local copy in App Manager.'
    : 'Unchecked items use this device. Install Contacts or Calculator on both devices to use its portable database. To edit a portable note, allow writing in Notes before insertion.';
  if (previous?.id === media.id && previous.mounted === media.mounted && previous.generation === media.generation) return;
  cartFiles.hidden = protectedMode || !media.files.length;
  cartFiles.replaceChildren();
  for (const [index, attachment] of media.files.entries()) {
    const row = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = attachment.name + ' · ' + attachment.kind + ' · ' + attachment.size.toLocaleString() + ' bytes';
    row.append(label);
    if (media.mounted) {
      const link = document.createElement('button');
      link.textContent = 'Download';
      link.setAttribute('aria-label', 'Download ' + attachment.name);
      link.onclick = () => send('cart-file-' + index);
      row.append(link);
    }
    cartFiles.append(row);
  }
}

cartOptions.onchange = () => updateControls();
cartMount.onclick = () => send('cart-mount', JSON.stringify(mountOptions()));
cartEject.onclick = () => send('cart-eject');
openCalculator.onclick = () => send('launch', 'calculator');
openContacts.onclick = () => send('launch', 'contacts');
downloadContacts.onclick = () => send('cart-contacts-db');
downloadDatabase.onclick = () => send('cart-calculator-db');
cartImport.onclick = () => cartSource.click();
cartExport.onclick = () => send('cart-export');
cartSource.onchange = () => {
  const source = cartSource.files?.[0];
  cartSource.value = '';
  if (!source) return;
  if (!/\.tascart$/i.test(source.name) || !source.size || source.size > 3 * 1024 * 1024 + (protectedMode ? 78 : 0)) {
    cartResult.textContent = 'Choose a .tascart file up to 3 MiB.';
    return;
  }
  if (confirm('Replace the ejected cartridge with ' + source.name + '? Export the current cartridge first if you need a copy.'))
    void send('cart-import', source);
};

function updateControls() {
  if (!active || guest) {
    showPhone({ state: 0, blocked: true }, true);
    findLab.update(false);
  }
  const asleep = page === 'Sleep';
  const mounted = mediaState?.cartridge.mounted;
  document.querySelector<HTMLSelectElement>('#choose-device')!.disabled = busy || !!mounted || !active;
  for (const button of buttons) {
    const key = button.dataset.key!;
    button.disabled = busy || (asleep && !['wake', 'home', 'reboot'].includes(key) && !key.startsWith('boot-'));
    if (key === 'wake') button.hidden = !asleep;
  }
  for (const button of selectors) {
    const key = button.dataset.key!;
    const running = key === 'boot-' + active?.core ||
      key === 'device-' + active?.unit.toLowerCase() ||
      (key.startsWith('app-') && active?.package?.id === 'notes-' + key.slice(4)) ||
      (Boolean(active?.package) && key === 'access-' + active?.access);
    button.setAttribute('aria-pressed', String(running));
    button.disabled = busy || (asleep && !key.startsWith('boot-')) || running || !active || button.hasAttribute('data-incompatible') ||
      (key === 'access-write' && !active.package?.requested.includes('write'));
  }
  if (mounted) for (const button of buttons) {
    if (/^(boot-|device-|reboot$)/.test(button.dataset.key!) ||
        (mediaState?.cartridge.options?.note && /^(access-|app-)/.test(button.dataset.key!))) button.disabled = true;
  }
  const { apps, note, organizer, database, contacts } = mountOptions();
  cartOptions.disabled = busy || !active || !!mounted || !!active.cartridge.error;
  cartMount.disabled = cartOptions.disabled || asleep || (guest && !mediaState?.cartridge.exists) || !(apps || note || organizer || database || contacts);
  openCalculator.disabled = openContacts.disabled = busy || asleep || !mounted;
  downloadDatabase.disabled = downloadContacts.disabled = busy || !mounted;
  const readOnly = !!(portableDatabase() && active?.cartridge.options?.readOnly);
  dataAccess.disabled = busy || asleep || readOnly;
  if (readOnly) document.querySelector<HTMLButtonElement>('[data-key=erase-history]')!.disabled = true;
  cartEject.disabled = busy || !mounted;
  cartImport.disabled = busy || !active || !!mounted;
  cartExport.disabled = cartImport.disabled || !!active?.cartridge.error || (protectedMode && !active?.cartridge.exists);
  for (const button of cartFiles.querySelectorAll('button')) button.disabled = busy || !mounted;
  openManager.disabled = busy || asleep || !active || !!mounted;
  notes.disabled = busy || asleep || !active?.package;
  for (const button of manager.querySelectorAll('button')) {
    button.disabled = busy || (!active && button.id !== 'close-manager') || button.hasAttribute('data-incompatible');
  }
  apply.disabled = busy || !active || !candidate;
  updateEditor();
}

function review(info: Inspection, bytes: ArrayBuffer) {
  const { enabled } = active!.device;
  const missing = missingFeatures(info.requires, enabled);
  const availability = (names: string[]) => names.map(name =>
    featureName(name) + (enabled.includes(name) ? ' (available)' : ' (unavailable)')).join(', ') || 'None';
  const previous = active!.apps.find(app => app.id === info.id);
  const action = previous ? 'update' : 'install';
  document.querySelector('#package-name')!.textContent = info.id;
  const revision = previous ? previous.revision + ' → ' + info.revision : String(info.revision);
  document.querySelector('#package-info')!.textContent = 'Revision ' + revision + ' · ' + info.bytes + ' bytes';
  document.querySelector('#package-required')!.textContent = availability(info.requires);
  document.querySelector('#package-optional')!.textContent = availability(info.optional);
  document.querySelector('#package-permission')!.textContent =
    (info.requested.includes('write') ? 'Requests read and write. ' : 'Requests read only. ') +
    (info.events && organizerApps.has(info.id) ? 'Check service permissions in Settings → Preferences.'
      : (info.events ? 'Private app state only.' : 'Shared note access.') + ' Write access needs a separate grant.');
  document.querySelector('#digest')!.textContent = info.digest;
  apply.textContent = previous ? 'Update' : 'Install';
  preview.hidden = false;
  candidate = undefined;
  if (missing.length) {
    managerStatus.textContent = 'Cannot ' + action + '. Required features unavailable in QEMU: ' + missing.join(', ') + '.';
  } else if (previous?.revision === 0) {
    managerStatus.textContent = 'Restart the device. If this app stays unreadable, remove it before reinstalling.';
  } else if (previous && info.revision <= previous.revision) {
    managerStatus.textContent = 'Choose a revision newer than ' + previous.revision + ' to update this app.';
  } else if (!previous && active!.apps.length >= 8) {
    managerStatus.textContent = 'All eight slots are in use. Remove an app before installing another.';
  } else {
    candidate = { action, info, bytes };
    managerStatus.textContent = '';
  }
}

openManager.addEventListener('click', () => {
  managerStatus.textContent = '';
  clearPreview();
  manager.showModal();
  manager.scrollTop = 0;
});
document.querySelector('#close-manager')!.addEventListener('click', () => manager.close());
manager.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
manager.addEventListener('close', () => {
  clearPreview();
  if (active?.event?.ui) canvas.focus({ preventScroll: true });
});
choose.addEventListener('click', () => file.click());
for (const example of manager.querySelectorAll<HTMLButtonElement>('[data-example]')) {
  example.onclick = async () => {
    if (busy) return;
    clearPreview();
    try {
      const response = await fetch('/' + example.dataset.example);
      if (!response.ok) throw Error();
      const bytes = await response.arrayBuffer();
      if (manager.open) await send('inspect', bytes);
    } catch { managerStatus.textContent = 'Could not load the local example.'; }
  };
}
file.addEventListener('change', () => {
  const selected = file.files?.[0];
  clearPreview();
  if (!selected) return;
  if (!/\.tasc$/i.test(selected.name) || selected.size < 88 || selected.size > 65624) {
    managerStatus.textContent = 'Choose a .tasc file between 88 and 65,624 bytes.';
    return;
  }
  send('inspect', selected);
});
apply.addEventListener('click', () => {
  if (!candidate) return;
  const { action, info, bytes } = candidate;
  if (confirm(apply.textContent + ' ' + info.id + ' revision ' + info.revision +
    '? Only continue if you trust this file. ' + (info.events && organizerApps.has(info.id) ? 'Review service permissions in Settings → Preferences.' : info.events ? 'It can read its own saved state.' :
      'It will start now and can read your shared note.'))) {
    send(action, bytes, info.digest);
  }
});

async function send(key: string, payload?: string | File | ArrayBuffer, digest?: string) {
  if (busy || (protectedMode && !session)) return;
  const switching = key.startsWith('boot-') || key.startsWith('device-');
  const media = key.startsWith('cart-');
  const download = key === 'cart-export' || key === 'cart-calculator-db' || key === 'cart-contacts-db' || key.startsWith('cart-file-');
  const managing = manager.open;
  if (key === 'event-write' && !confirm(portableDatabase()
    ? active?.event?.id === 'contacts'
      ? 'Allow Contacts to change this cartridge’s address book until ejection? Your local contacts stay separate.'
      : 'Allow Calculator to save history on this cartridge until you eject it? Your local history stays separate.'
    : 'Allow this app to save its private progress on this device?')) return;
  if (key === 'access-write') {
    if (!active?.package?.requested.includes('write')) return;
    const { id } = active.package;
    const name = active.apps.some(app => app.active && app.bundled) ? 'Notes (' + shortcutNames.get(id) + ')' : id;
    if (!confirm('Allow ' + name + ' to edit and delete the shared note? This device will remember your choice.')) return;
  }
  if (key === 'remove' && !confirm('Remove ' + payload + ' from this device? ' +
      (typeof payload === 'string' && organizerApps.has(payload) ? 'Shared Organizer records and pending alerts will remain.'
        : active?.apps.some(app => app.id === payload && app.events) ? 'Its private progress will be deleted.' : 'Your saved note will stay.'))) return;
  if (key === 'erase-history' && !confirm(portableDatabase()
    ? 'Clear Calculator history on the cartridge?' : 'Clear this app’s history on the device?')) return;
  if (key === 'save' && save.disabled) return;
  if (key === 'clear') {
    if (clear.disabled || !confirm('Delete the saved note and discard any edits?')) return;
  } else if (!download && key !== 'save' && key !== 'inspect' && dirty() && !confirm('Discard unsaved edits?')) return;
  if ((switching || (media && !download)) &&
      ((page === 'Calendar' && active?.calendar.mode) || page === 'Clock' || !contactInput.hidden) &&
      !confirm('Leave this editor? Unsaved changes will be lost.')) return;
  if (protectedMode && key.startsWith('device-')) return lockMonitor(key.slice(-1).toUpperCase());
  const needsCode = protectedMode && (key === 'cart-mount' || key === 'cart-import');
  if (needsCode && !/^[a-f0-9]{64}$/i.test(cartCode.value)) {
    cartResult.textContent = 'Enter the 64 digits of the cartridge recovery code.';
    cartCode.focus();
    return;
  }
  if (needsCode && cartCode.type === 'text' && !confirm('Have you saved the separate cartridge recovery code?')) return;
  busy = true;
  let release!: () => void;
  transaction = new Promise<void>(resolve => { release = resolve; });
  cancelPreview();
  updateControls();
  if (managing) {
    managerStatus.textContent = key === 'inspect' ? 'Checking package…' : 'Updating the device…';
  } else {
    state.textContent = switching ? 'Starting the selected device…'
      : key.startsWith('access-') ? 'Saving access on the device…'
      : key.startsWith('app-') ? 'Loading the Notes app…' : 'Reading serial output…';
  }
  if (media) cartResult.textContent = key === 'cart-mount' ? 'Checking cartridge…' : 'Reading cartridge…';
  try {
    await pendingPreview;
    let body = payload instanceof File ? await payload.arrayBuffer() : payload;
    if (needsCode) {
      body = await new Blob([cartCode.value, body!]).arrayBuffer();
      cartCode.value = '';
      cartCode.type = 'password';
    }
    const headers: Record<string, string> = { 'X-Tasc-Console': '1', 'X-Tasc-Session': session, 'X-Tasc-Revision': revision };
    if (digest) headers['X-Tasc-Digest'] = digest;
    const response = await fetch('/input/' + key, {
      method: 'POST', headers, body: key === 'save' ? note.value : body,
      signal: AbortSignal.timeout(switching ? 360000 : managing || media ? 120000 : 20000),
    });
    if (protectedMode && response.status === 401) return location.reload();
    if (response.status === 422 && response.headers.get('Content-Type')?.startsWith('application/json')) {
      const error: Pick<Frame, 'revision' | 'cartridge' | 'unit'> & { message: string } = await response.json();
      revision = error.revision;
      if (active) active.cartridge = error.cartridge;
      renderCartridge(error);
      cartLab.open = true;
      cartResult.textContent = state.textContent = error.message;
      return;
    }
    if ((media || mediaState?.cartridge.mounted) && [400, 409, 422].includes(response.status)) {
      cartResult.textContent = state.textContent = (await response.text()).trim() || 'Check the cartridge and try again.';
      return;
    }
    if (managing && [400, 409, 422].includes(response.status)) {
      managerStatus.textContent = (await response.text()).trim() || 'The device declined the request. Check the package and try again.';
      return;
    }
    if (response.status === 403 || response.status === 412) {
      active = undefined;
      state.textContent = response.status === 403
        ? 'Access denied. Keep a copy of edits and press Home.'
        : 'Device changed elsewhere. Keep a copy of edits and press Home.';
      if (managing) managerStatus.textContent = state.textContent;
      if (media) cartResult.textContent = state.textContent;
      return;
    }
    if (!response.ok) throw new Error('No frame');
    if (download) {
      const file = key === 'cart-export' ? undefined : mediaState?.cartridge.files[Number(key.slice('cart-file-'.length))];
      const anchor = document.createElement('a');
      anchor.href = URL.createObjectURL(await response.blob());
      // Keep arbitrary imported names from suggesting an executable download.
      const dataFile = /\.(?:png|jpe?g|gif|webp|heic|avif|pbf|mbtiles|pmtiles|sqlite3?|db|bin)$/i;
      anchor.download = key === 'cart-contacts-db' ? 'contacts.sqlite'
        : key === 'cart-calculator-db' ? 'calculator.sqlite'
        : file ? file.name + (dataFile.test(file.name) ? '' : '.bin') : 'portable.tascart';
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(anchor.href), 30000);
      cartResult.textContent = state.textContent = 'Download requested.';
      return;
    }
    if (key === 'inspect' && body instanceof ArrayBuffer) {
      review(await response.json(), body);
      return;
    }
    const frame: Frame = await response.json();
    if (key === 'frame' && frame.revision !== revision) {
      active = undefined;
      state.textContent = 'Device changed elsewhere. Press Home to reconnect.';
      return;
    }
    const { pixels, boot, output: lines, note: text } = frame;
    display = frame.display;
    draw(pixels);
    // An Organizer package uses service inputs. Its compatibility widget
    // must never expose Calculator shortcuts or countdown controls.
    const service = frame.event && organizerApps.has(frame.event.id);
    active = { unit: frame.unit, cartridge: frame.cartridge, calendar: frame.calendar, launcher: frame.launcher, core: frame.core, device: frame.device,
      package: frame.package, apps: frame.apps, access: frame.access, event: service ? undefined : frame.event };
    revision = frame.revision;
    renderCartridge(active);
    if (switching || media) cartResult.textContent = key === 'cart-import' ? 'Cartridge imported.'
      : key === 'cart-eject' ? 'Ejected. Choose another device or export the cartridge.' : '';
    renderProfile(frame.device);
    renderApps(active);
    output.textContent = protectedMode ? '' : [...boot, ...lines].join('\n');
    output.scrollTop = output.scrollHeight;
    const editing = Boolean(active.package) && typeof text === 'string';
    if (frame.finder.state === 1 && finderState !== 1) nearby.open = true;
    finderState = frame.finder.state;
    showPhone(frame.finder, guest);
    findLab.update(!!frame.finder.mesh && !frame.finder.blocked && !guest);
    page = frame.runtime.page;
    if (protectedMode && page === 'Sleep') return lockMonitor();
    renderAgenda(frame.calendar);
    home = page === 'Home';
    selection = frame.runtime.selection;
    splash = page === 'Splash';
    const screenName = page === 'Calendar' ? 'Organizer' : active.event?.ui?.title ?? page;
    canvas.setAttribute('aria-label', 'Tasc · ' + screenName);
    canvas.classList.add('interactive');
    if (editing && editor.hidden) serial.open = false;
    if (!editing && !editor.hidden) serial.open = true;
    document.querySelector<HTMLElement>('#navigation')!.hidden = editing;
    editor.hidden = !editing;
    saved = note.value = editing ? text! : '';
    if (editing) {
      note.setSelectionRange(saved.length, saved.length);
      if (!managing || key === 'launch') note.focus({ preventScroll: true });
    }
    if (['calendar', 'alarms', 'tasks'].includes(key)) canvas.focus({ preventScroll: true });
    state.textContent = 'QEMU connected · Device ' + active.unit + ' · ' + (active.core === 'rust' ? 'Rust' : 'TinyGo') + ' Core'
      + ' · ' + screenName + (frame.runtime.saved ? '' : ' · Power settings not saved')
      + (display.saved ? '' : ' · Display settings not saved');
    if (key === 'copy' && frame.clipboard) {
      try {
        await navigator.clipboard.writeText(frame.clipboard);
        state.textContent = textApp(active.event?.id) ? 'Text copied on device and computer.'
          : 'Copied ' + frame.clipboard + ' on device and computer.';
      } catch { window.prompt('Copied on device. Copy this value to your computer', frame.clipboard); }
    }
    if (active.event?.error) state.textContent = 'App command failed. Check access and input.';
    if (!active.event && page === 'Timer') state.textContent = 'Install an event app from App Manager to use this slot.';
    if (service && page === 'Timer') state.textContent = 'Open Organizer to use Calendar, Clock and Tasks.';
    if (managing) {
      const id = candidate?.info.id;
      clearPreview();
      if (key === 'launch') manager.close();
      else managerStatus.textContent = key === 'remove'
        ? 'Removed ' + payload + '. Your saved note is unchanged.'
        : (key === 'install' ? 'Installed ' : 'Updated ') + id +
          (id && organizerApps.has(id) ? ' · Open Organizer to launch' : ' · Read only');
    }
  } catch {
    if (key === 'inspect') {
      managerStatus.textContent = 'Could not inspect this file. Check the file and the QEMU connection.';
      return;
    }
    active = undefined;
    state.textContent = switching ? 'Device change unconfirmed. Press Home to reconnect.'
      : key === 'save' || key === 'clear'
      ? 'Write unconfirmed. Keep a copy and check QEMU.'
      : 'No frame received. Check QEMU and press Home.';
    if (managing) managerStatus.textContent = 'Change unconfirmed. Close App Manager and press Home to check the device.';
    if (media) cartResult.textContent = 'Cartridge change unconfirmed. Press Home to reconnect.';
  } finally {
    busy = false;
    release();
    updateControls();
  }
}

dataAccess.onclick = () => guestInput(active?.event?.access === 'write' ? 'event-read' : 'event-write');
timerAccess.onclick = () => send(active?.event?.access === 'write' ? 'event-read' : 'event-write');
function refreshClock() {
  if (!active || busy || findLab.busy() || manager.open || document.hidden) return;
  const minute = Math.floor(Date.now() / 60000);
  // The AGENDA slot is the Organizer page. Only a guest (1) can run a
  // stopwatch. A minute refresh also lets the monitor observe scheduled wake.
  if (page === 'Finder' || (finderState && editor.hidden && nearby.open) ||
      active.event?.running || (page === 'Calendar' && active.calendar.slot === 1 && !active.calendar.mode) ||
      minute !== refreshMinute) {
    refreshMinute = minute;
    if (!editor.hidden) schedulePreview();
    else void send('frame');
  }
}
window.setInterval(refreshClock, 1000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { refreshMinute = -1; refreshClock(); }
});
for (const button of buttons) button.addEventListener('click', () => {
  const key = button.dataset.key!;
  if (['Calendar', 'Clock'].includes(page) && ['up', 'down', 'open'].includes(key)) {
    agendaKey(key === 'open' ? 'Enter' : key === 'up' ? 'ArrowUp' : 'ArrowDown');
  } else void send(key);
});

// Resolve each key against the last reply, including rapid typing across
// multiple fields. A switch, stale revision or lost connection ends the batch.
let agendaQueue = Promise.resolve();
function queueAgenda(command: (a: Agenda) => Promise<void> | undefined) {
  const screen = page, core = active?.core;
  agendaQueue = agendaQueue.then(async () => {
    await transaction;
    if (!active || active.core !== core || page !== screen || manager.open) return;
    await command(active.calendar);
  });
}
function agendaAction(command: string) {
  queueAgenda(async () => {
    await send(command);
    if ((command === 'clk-time' || command === 'clk-date') && !clockInput.hidden)
      clockInput.focus({ preventScroll: true });
  });
}
function agendaKey(key: string, textOnly = false) {
  queueAgenda(a => {
    const clock = page === 'Clock';
    const field = clock ? a.field : a.mode;
    const typing = clock ? a.editingManual && (field === 2 || field === 3) : field === 1 || field === 2;
    if (textOnly || (typing && [...key].length === 1)) {
      if (!typing) return;
      if (!key || invalidText.test(key) || key.includes('\n') || encoder.encode(key).length > (clock ? 14 : 79) ||
          ((clock || field === 2) && !/^\d+$/.test(key))) {
        state.textContent = !clock && field === 1 ? 'Enter one line of text, up to 79 UTF-8 bytes.' : 'Enter digits only.';
        return;
      }
      return send(clock ? 'clk-type' : 'cal-type', key);
    }
    if (key === 'Backspace' && typing) return send(clock ? 'clk-bk' : 'cal-bk');
    if (key === 'Escape') return send(clock ? 'clk-cancel' : 'back');
    if (clock) {
      if (key === 'Enter') return send(!field ? 'clk-source' : field === 4 ? 'clk-save' : 'clk-down');
      if (key === 'ArrowUp' || key === 'ArrowDown') return send(key === 'ArrowUp' ? 'clk-up' : 'clk-down');
      if (key === 'ArrowLeft' || key === 'ArrowRight')
        return send(!field ? 'clk-source' : key === 'ArrowLeft' ? 'clk-minus' : 'clk-plus');
    } else {
      const action = key === 'F1' ? 'org-left' : key === 'F2' ? 'org-right'
        : navigate('Calendar', { source: 'keyboard', key });
      if (action) return send(action);
    }
  });
}
for (const input of [calendarInput, clockInput]) {
  input.onbeforeinput = event => {
    if (event.inputType === 'deleteContentBackward') {
      event.preventDefault();
      agendaKey('Backspace');
    }
  };
  input.oninput = event => {
    if (event instanceof InputEvent && event.isComposing) return;
    if (input.value && !input.hidden) agendaKey(input.value, true);
    input.value = '';
  };
}
// The UART allows one request at a time. Preserve rapid keystrokes while
// discarding queued input after a session change or an app exit.
let guestQueue = Promise.resolve();
function queueGuest(request: (ui: GuestUI) => Promise<void> | undefined) {
  const guest = active?.event;
  const core = active?.core;
  guestQueue = guestQueue.then(async () => {
    await transaction;
    if (manager.open || !active?.event?.ui || active.core !== core || active.event.id !== guest?.id) return;
    const ui = active.event.ui;
    // Never let an input queued before the radio review appeared approve a transmission.
    if ((guest.id === 'mesh' || guest.id === 'find-me') && confirming(ui.caption) &&
        (guest.ui?.caption !== ui.caption || guest.ui.value !== ui.value)) return;
    await request(ui);
  });
}
function guestInput(command: string, value?: string) {
  queueGuest(() => send(command, value));
}

// Resolve each key against the last acknowledged frame. A fast typist can
// already be entering the phone number while Name is still on the display.
function textKey(key: string, textOnly = false) {
  const id = active?.event?.id;
  if (!textApp(id)) return;
  queueGuest(ui => {
    const editing = editField(id, ui.caption);
    const review = confirming(ui.caption);
    const press = (action: string) => send('key-' + action.charCodeAt(0));
    if (textOnly || (editing && key.length === 1)) {
      if (!editing) return;
      const input = (ui.value === '_' ? '' : ui.value) + key;
      if (!/^[ -~]{1,16}$/.test(input)) {
        state.textContent = 'Enter up to 16 printable ASCII characters.';
        return;
      }
      if (ui.caption.startsWith('Phone') && !/^\+?\d*$/.test(input)) {
        state.textContent = 'Enter digits with an optional leading +.';
        return;
      }
      return send('paste', key);
    }
    if (editing && key === 'Backspace') return press('B');
    if ((editing || (review && id !== 'mesh')) && key === 'Enter') return press('K');
    if ((editing || review || ui.caption.startsWith('*')) && key === 'Escape') return press('X');
    if (!editing && !review && ui.actions.includes('<') && (key === 'ArrowLeft' || key === 'ArrowRight'))
      return press(key === 'ArrowLeft' ? '<' : '>');
    if (key.length === 1 && ui.actions.includes(key.toUpperCase())) return press(key.toUpperCase());
    const navigation = navigate('Timer', { source: 'keyboard', key });
    if (navigation) return send(navigation);
  });
}

// The field opens a touch keyboard. The app owns the displayed text.
contactInput.addEventListener('beforeinput', event => {
  if (event.inputType === 'deleteContentBackward') {
    event.preventDefault();
    textKey('Backspace');
  }
});
contactInput.addEventListener('input', event => {
  if (event instanceof InputEvent && event.isComposing) return;
  if (contactInput.value) textKey(contactInput.value, true);
  contactInput.value = '';
});

function pasteNumber(input: string) {
  if (active?.event?.id === 'units') {
    if (!/^[ -~]{1,31}$/.test(input)) { state.textContent = 'Paste a short decimal number.'; return; }
    guestInput('paste', input);
    return;
  }
  const value = input.trim();
  if (!/^[+-]?(?:\d{1,8}(?:[.,]\d{0,6})?|[.,]\d{1,6})$/.test(value)) {
    state.textContent = 'Paste a number with up to 8 whole and 6 decimal digits.';
    return;
  }
  guestInput('paste', value);
}
document.querySelector<HTMLButtonElement>('#paste-value')!.onclick = async () => {
  const session = active;
  let input;
  try { input = await navigator.clipboard.readText(); }
  catch { input = window.prompt('Paste a number'); }
  if (input !== null && active === session && active?.event?.ui) pasteNumber(input);
};
document.addEventListener('paste', event => {
  if (!manager.open && (page === 'Calendar' || page === 'Clock') && event.clipboardData) {
    event.preventDefault();
    agendaKey(event.clipboardData.getData('text/plain'), true);
    return;
  }
  if (manager.open || !active?.event?.ui || (!textApp(active.event.id) && !numericApp(active.event.id)) || !event.clipboardData) return;
  event.preventDefault();
  const text = event.clipboardData.getData('text/plain');
  if (textApp(active.event.id)) textKey(text, true);
  else pasteNumber(text);
});

canvas.addEventListener('click', async event => {
  if (manager.open || !active || (busy && !active.event?.ui)) return;
  const bounds = canvas.getBoundingClientRect();
  const x = Math.floor((event.clientX - bounds.left) * canvas.width / bounds.width);
  const y = Math.floor((event.clientY - bounds.top) * canvas.height / bounds.height);
  if (y >= 272 && !reminder.hidden) return reminder.click();
  if (['Settings', 'Power', 'Device', 'Finder', 'Sleep'].includes(page)) {
    const action = settingsHit(page, display.size, x, y);
    if (action) await send(action);
    return;
  }
  if (home) {
    const { top, height, step } = launcherRows(display.size);
    const row = Math.floor((y - top) / step);
    if (x < 12 || x >= 228 || row < 0 || row >= homeItems.length || (y - top) % step >= height) return;
    if (row === 2 && notes.disabled) return;
    // Let the Core select the row so Back restores the same highlight.
    const distance = (row - selection + homeItems.length) % homeItems.length;
    const steps = Math.min(distance, homeItems.length - distance);
    for (let i = 0; active && home && i < steps; i++) await send(steps === distance ? 'down' : 'up');
    if (active && home && selection === row) await send('open');
    return;
  }
  if (splash) return send('home');
  const layout = layoutFor(display.size);
  if (y < Math.max(44, layout.header)) {
    if (x < 48) send('back');
    else if (x >= 192) send('home');
  } else if (page === 'Calendar' || page === 'Clock') {
    const action = page === 'Calendar' ? (y >= 270 ? softKeys[Math.floor(x / 80)] : undefined) : clockHit(x, y);
    if (action) agendaAction(action);
  } else if (active.event?.ui) {
    const { actions, columns } = active.event.ui;
    const top = layout.header + 52;
    if (x < 10 || x >= 230 || y < top || y >= 314) return;
    // Match the native renderer, which rounds each cell boundary down.
    const col = Math.ceil((x - 10 + 1) * columns / 220) - 1;
    const row = Math.ceil((y - top + 1) * (actions.length / columns) / (314 - top)) - 1;
    guestInput('key-' + actions.charCodeAt(row * columns + col));
  } else if (active.event) {
    if (y >= 160 && y < 208 && !active.event.running && (x < 72 || x >= 168)) send(x < 72 ? 'up' : 'down');
    else if (y >= 211 && y < 256) timerAccess.click();
    else if (y >= Math.min(266, layout.button) && y < 310) send(x < 146 ? 'open' : 'reset');
  } else if (editor.hidden) return;
  else if (y < layout.footer) {
    const position = caretAt(note.value, note.selectionEnd, x, y, display.size);
    note.focus({ preventScroll: true });
    note.setSelectionRange(position, position);
    schedulePreview();
  } else if (y >= Math.min(266, layout.button) && y < 310) {
    if (x >= 12 && x < 142) save.click();
    else if (x >= 150 && x < 228) clear.click();
  }
});
document.addEventListener('keydown', event => {
  if ((protectedMode && !session) || manager.open || event.isComposing || event.repeat) return;
  if (event.target instanceof Element && event.target.closest('#cartridge-lab, #units')) return;
  if (page === 'Sleep' && !event.ctrlKey && !event.metaKey && !['Tab', 'Shift', 'Alt', 'Control', 'Meta'].includes(event.key)) {
    event.preventDefault();
    void send('wake');
    return;
  }
  if (event.altKey && !event.ctrlKey && !event.metaKey) {
    const altKey = event.code || event.key;
    const action = altKey === 'Enter' ? 'home' : altKey === 'Backspace' ? 'back'
      : (['Home', 'Settings', 'Power', 'Device', 'Calendar'].includes(page) || active?.event) && (altKey === 'KeyE' || altKey === 'Digit2') ? 'up'
      : (['Home', 'Settings', 'Power', 'Device', 'Calendar'].includes(page) || active?.event) && (altKey === 'KeyX' || altKey === 'Digit8') ? 'down' : undefined;
    if (action) {
      event.preventDefault();
      send(action);
    }
    return;
  }
  if (!editor.hidden && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault();
    send('save');
    return;
  }
  if (!editor.hidden && event.key !== 'Escape') return;
  if (active?.event?.ui && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c' && !window.getSelection()?.toString()) {
    if (!copyAvailable(active.event.id, active.event.ui.caption)) return;
    event.preventDefault();
    guestInput('copy');
    return;
  }
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  if (page === 'Finder' && !event.repeat && event.key.toLowerCase() === 'm') {
    event.preventDefault();
    return void send('find-mesh');
  }
  if (home && event.key.toLowerCase() === 'n') {
    event.preventDefault();
    notes.click();
    return;
  }
  if (event.key === 'Enter' && event.target instanceof Element && event.target.matches('button,summary')) return;
  if (active && (page === 'Calendar' || page === 'Clock')) {
    if ([...event.key].length === 1 || event.key === 'Backspace' || (page === 'Calendar' && ['F1', 'F2'].includes(event.key)) ||
        navigate(page, { source: 'keyboard', key: event.key })) {
      if (event.key === ' ' && event.target instanceof Element && event.target.matches('button,summary')) return;
      event.preventDefault();
      if (event.target instanceof Element && event.target.matches('button,summary')) canvas.focus({ preventScroll: true });
      agendaKey(event.key);
    }
    return;
  }
  const ui = active?.event?.ui;
  if (ui) {
    if (textApp(active?.event?.id)) {
      if (event.key.length === 1 || event.key === 'Backspace' || navigate('Timer', { source: 'keyboard', key: event.key })) {
        event.preventDefault();
        // A recent click on Enable saving can still own keyboard focus.
        // Return it to the device before Enter can toggle that grant.
        if (event.target instanceof Element && event.target.matches('button,summary'))
          canvas.focus({ preventScroll: true });
        textKey(event.key);
      }
      return;
    }
    const id = active?.event?.id;
    if (id === 'find-me' && confirming(ui.caption) && event.key === 'Escape') {
      event.preventDefault();
      guestInput('key-88');
      return;
    }
    const typed = event.key.length === 1 && !ui.actions.includes(event.key) && ui.actions.includes(event.key.toLowerCase())
      ? event.key.toLowerCase() : event.key;
    const key = typed.length === 1 && ui.actions.includes(typed)
      ? typed : numericApp(id) ? numericKey(id, typed) : typed.toUpperCase();
    const action = key.length === 1 && ui.actions.includes(key)
      ? 'key-' + key.charCodeAt(0)
      : (id === 'calculator'
        ? new Map([['H', 'older'], ['J', 'newer'], ['R', 'recall'], ['Y', 'copy'], ['V', 'paste']]).get(key) : undefined)
        ?? navigate('Timer', { source: 'keyboard', key: event.key });
    if (action) {
      event.preventDefault();
      guestInput(action);
    }
    return;
  }
  const command = navigate(page, { source: 'keyboard', key: event.key });
  if (command) {
    event.preventDefault();
    send(command);
  }
});
// The monitor session and recovery codes stay out of URLs and browser storage.
const unlockPanel = document.querySelector<HTMLElement>('#unlock-panel')!;
const main = document.querySelector<HTMLElement>('main')!;
const deviceCode = document.querySelector<HTMLInputElement>('#device-code')!;
const lockButton = document.querySelector<HTMLButtonElement>('#lock-device')!;
const selectedUnit = new URLSearchParams(location.search).get('device');
const requestedUnit: DeviceId = isDevice(selectedUnit) ? selectedUnit : 'A';
let idleLock: number | undefined;

async function lockMonitor(unit: string = requestedUnit) {
  const token = session;
  session = '';
  clearTimeout(idleLock);
  main.hidden = true;
  cartCode.value = deviceCode.value = '';
  cancelPreview();
  try {
    if (token) await fetch('/input/lock', {
      method: 'POST', headers: { 'X-Tasc-Console': '1', 'X-Tasc-Session': token }, keepalive: true,
    });
  } finally { location.replace('/?device=' + unit); }
}

function generate(input: HTMLInputElement) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  input.type = 'text';
  input.value = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  bytes.fill(0);
  input.focus();
  input.select();
}

if (!protectedMode) void send('home');
else {
  main.hidden = true;
  const assigned = document.body.dataset.protected!;
  const existing = assigned.includes(requestedUnit);
  const picker = document.querySelector<HTMLSelectElement>('#profile-picker')!;
  const add = document.querySelector<HTMLButtonElement>('#new-profile')!;
  for (const id of devices)
    picker.add(new Option('Device ' + id + (assigned.includes(id) ? '' : ' · New'), id));
  picker.value = requestedUnit;
  picker.onchange = () => location.replace('/?device=' + picker.value);
  const next = devices.find(id => id !== requestedUnit && !assigned.includes(id));
  add.hidden = !next;
  if (next) {
    add.textContent = 'Add device ' + next;
    add.onclick = () => location.replace('/?device=' + next);
  }
  const generateDevice = document.querySelector<HTMLButtonElement>('#generate-device')!;
  const unlock = document.querySelector<HTMLButtonElement>('#unlock-device')!;
  const feedback = document.querySelector<HTMLElement>('#unlock-message')!;
  unlockPanel.hidden = false;
  document.querySelector('#unlock-heading')!.textContent = (existing ? 'Unlock' : 'Create') + ' device ' + requestedUnit;
  document.querySelector('#unlock-instructions')!.textContent = existing
    ? 'Enter the recovery code for this device. The cartridge has its own code.'
    : 'Generate a random code and keep a copy outside this browser before creating the device.';
  generateDevice.hidden = existing;
  generateDevice.onclick = () => generate(deviceCode);
  document.querySelector<HTMLButtonElement>('#generate-cart')!.onclick = () => generate(cartCode);
  unlock.textContent = existing ? 'Unlock' : 'Create device';
  const resetLock = () => {
    clearTimeout(idleLock);
    if (session) idleLock = window.setTimeout(() => void lockMonitor(), 9 * 60 * 1000);
  };
  for (const event of ['pointerdown', 'keydown']) document.addEventListener(event, resetLock);
  const guestButton = document.querySelector<HTMLButtonElement>('#guest-device')!;
  unlock.onclick = () => startSession(false);
  guestButton.onclick = () => startSession(true);
  async function startSession(temporary: boolean) {
    if (!temporary && !/^[a-f0-9]{64}$/i.test(deviceCode.value)) {
      feedback.textContent = 'Use a generated 64-digit recovery code.';
      return;
    }
    if (!temporary && !existing && !confirm('Have you saved the recovery code for device ' + requestedUnit + '?')) return;
    picker.disabled = add.disabled = guestButton.disabled = unlock.disabled = true;
    feedback.textContent = 'Starting protected firmware…';
    try {
      const body = temporary ? requestedUnit : requestedUnit + Number(existing) + deviceCode.value.toLowerCase();
      deviceCode.value = '';
      deviceCode.type = 'password';
      const response = await fetch(temporary ? '/input/guest' : '/input/unlock', {
        method: 'POST', headers: { 'X-Tasc-Console': '1' }, body,
      });
      if (!response.ok) {
        feedback.textContent = (await response.text()) || 'Check your recovery code.';
        return;
      }
      const result = await response.json();
      session = result.session;
      guest = temporary;
      if (guest) {
        lockButton.textContent = 'End guest session';
        document.querySelector<HTMLElement>('#guest-notice')!.hidden = false;
        cartLab.open = true;
      }
      revision = result.revision;
      unlockPanel.hidden = true;
      main.hidden = false;
      lockButton.hidden = false;
      document.querySelector<HTMLElement>('#units')!.hidden = true;
      const choose = document.querySelector<HTMLSelectElement>('#choose-device')!;
      for (const id of devices)
        choose.add(new Option('Device ' + id + (id === requestedUnit || assigned.includes(id) ? '' : ' · New'), id));
      choose.value = requestedUnit;
      choose.hidden = false;
      choose.onchange = () => {
        const nextId = choose.value;
        choose.value = requestedUnit;
        if (isDevice(nextId) && nextId !== requestedUnit) void send('device-' + nextId.toLowerCase());
      };
      for (const item of document.querySelectorAll<HTMLButtonElement>('[data-example^="secure-note"]')) item.hidden = false;
      await send('home');
      if (guest) cartCode.focus();
      resetLock();
    } catch { feedback.textContent = 'No confirmed unlock. Check the monitor and reload.'; }
    finally { picker.disabled = add.disabled = guestButton.disabled = unlock.disabled = false; }
  }
  lockButton.onclick = () => void lockMonitor();
  window.addEventListener('pagehide', () => {
    if (!session) return;
    main.hidden = true;
    void fetch('/input/lock', {
      method: 'POST', headers: { 'X-Tasc-Console': '1', 'X-Tasc-Session': session }, keepalive: true,
    });
    session = '';
  });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
}
