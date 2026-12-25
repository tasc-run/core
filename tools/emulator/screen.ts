// SPDX-License-Identifier: MPL-2.0
import { caretAt, launcherRows, layoutFor } from '../../simulator/caret.ts';

import { navigate, settingsHit } from '../../simulator/input.ts';

type Core = 'rust' | 'tinygo';
type App = { id: string; revision: number; requested: string[]; events?: boolean };
type Features = { requires: string[]; optional: string[] };
type Inspection = App & Features & { digest: string; bytes: number };
type GuestUI = { title: string; caption: string; value: string; focus: number; columns: number; actions: string };
type Device = {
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
type Frame = Device & { clipboard?: string; runtime: Runtime; display: Display; pixels: string; boot: string[]; output: string[]; revision: string; note?: string };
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
const serial = document.querySelector<HTMLDetailsElement>('main details')!;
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
const homeItems = ['Status', 'About', 'Notes', 'Settings', 'Timer'];
const dataAccess = document.querySelector<HTMLButtonElement>('#data-access')!;
const contactInput = document.querySelector<HTMLInputElement>('#contact-input')!;
const timerAccess = document.querySelector<HTMLButtonElement>('#timer-access')!;
const buttons = [...document.querySelectorAll<HTMLButtonElement>('main [data-key]')];
const selectors = buttons.filter(button => button.hasAttribute('aria-pressed'));
const encoder = new TextEncoder();
const dark = matchMedia('(prefers-color-scheme: dark)');
const invalidText = /[\x00-\x09\x0b-\x1f\x7f-\x9f\ud800-\udfff]/u;
let active: Device | undefined;
let candidate: { action: 'install' | 'update'; info: Inspection; bytes: ArrayBuffer } | undefined;
let busy = false;
let saved = '';
let revision = '';
let home = false;
let selection = 0;
let splash = false;
let page = 'Home';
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
  note.readOnly = busy || !active?.package || active.access !== 'write';
  save.disabled = note.readOnly || !dirty() || bytes === 0 || bytes > 512 || invalid;
  clear.disabled = note.readOnly || (!saved && !note.value);
  if (!active) feedback.textContent = 'Access unconfirmed';
  else if (active.access === 'read') feedback.textContent = 'Read only';
  else if (bytes > 512) feedback.textContent = 'Note too long';
  else if (invalid) feedback.textContent = 'Remove invalid characters';
  else if (dirty()) feedback.textContent = bytes ? 'Unsaved changes' : 'Use Clear to delete';
  else feedback.textContent = saved ? 'Saved on device' : 'Empty note';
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
          headers: { 'X-Tasc-Console': '1', 'X-Tasc-Revision': revision, 'Content-Type': 'application/json' },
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

function contactField(ui: GuestUI) {
  return /^(Name|Phone|Find)\b/.exec(ui.caption)?.[1];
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
  const field = guest?.id === 'contacts' && ui ? contactField(ui) : undefined;
  contactInput.hidden = !field;
  if (field) {
    contactInput.style.top = layoutFor(display.size).header / canvas.height * 100 + '%';
    contactInput.inputMode = field === 'Phone' ? 'tel' : 'text';
    contactInput.enterKeyHint = field === 'Name' ? 'next' : field === 'Find' ? 'search' : 'done';
    contactInput.setAttribute('aria-label', 'Contacts · ' + field);
  } else contactInput.value = '';
  if (ui) {
    document.querySelector<HTMLElement>('#calculator-actions')!.hidden = guest?.id === 'ledger' || guest?.id === 'contacts';
    document.querySelector<HTMLElement>('#ledger-help')!.hidden = guest?.id !== 'ledger';
    document.querySelector<HTMLElement>('#contacts-help')!.hidden = guest?.id !== 'contacts';
    dataAccess.textContent = event.access === 'write' ? 'Disable saving' : 'Enable saving';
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
  if (event) document.querySelector('#app-hint')!.textContent = ui
    ? guest?.id === 'contacts'
      ? 'Browse with Left and Right. Tap a field to type. Press Ctrl or ⌘ + C to copy the selected number.'
      : 'Tap a key, type its shortcut or move with the arrows and press Enter. Press Escape to return Home.'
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

function updateControls() {
  const asleep = page === 'Sleep';
  for (const button of buttons) {
    const key = button.dataset.key!;
    button.disabled = busy || (asleep && !['wake', 'home', 'reboot'].includes(key) && !key.startsWith('boot-'));
    if (key === 'wake') button.hidden = !asleep;
  }
  for (const button of selectors) {
    const key = button.dataset.key!;
    const running = key === 'boot-' + active?.core ||
      (key.startsWith('app-') && active?.package?.id === 'notes-' + key.slice(4)) ||
      (Boolean(active?.package) && key === 'access-' + active?.access);
    button.setAttribute('aria-pressed', String(running));
    button.disabled = busy || (asleep && !key.startsWith('boot-')) || running || !active || button.hasAttribute('data-incompatible') ||
      (key === 'access-write' && !active.package?.requested.includes('write'));
  }
  openManager.disabled = busy || asleep || !active;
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
    (info.events ? 'Private app state only.' : 'Shared note access.');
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
    '? Only continue if you trust this file. ' + (info.events ? 'It can read its own saved state.' :
      'It will start now and can read your shared note.'))) {
    send(action, bytes, info.digest);
  }
});

async function send(key: string, payload?: string | File | ArrayBuffer, digest?: string) {
  if (busy) return;
  const switching = key.startsWith('boot-');
  const managing = manager.open;
  if (key === 'event-write' && !confirm('Allow this app to save its private progress on this device?')) return;
  if (key === 'access-write') {
    if (!active?.package?.requested.includes('write')) return;
    const { id } = active.package;
    const name = active.apps.some(app => app.active && app.bundled) ? 'Notes (' + shortcutNames.get(id) + ')' : id;
    if (!confirm('Allow ' + name + ' to edit and delete the shared note? This device will remember your choice.')) return;
  }
  if (key === 'remove' && !confirm('Remove ' + payload + ' from this device? ' +
      (active?.apps.some(app => app.id === payload && app.events) ? 'Its private progress will be deleted.' : 'Your saved note will stay.'))) return;
  if (key === 'erase-history' && !confirm('Clear this app’s history on the device?')) return;
  if (key === 'save' && save.disabled) return;
  if (key === 'clear') {
    if (clear.disabled || !confirm('Delete the saved note and discard any edits?')) return;
  } else if (key !== 'save' && key !== 'inspect' && dirty() && !confirm('Discard unsaved edits?')) return;
  busy = true;
  cancelPreview();
  updateControls();
  if (managing) {
    managerStatus.textContent = key === 'inspect' ? 'Checking package…' : 'Updating the device…';
  } else {
    state.textContent = switching ? 'Starting the selected Core…'
      : key.startsWith('access-') ? 'Saving access on the device…'
      : key.startsWith('app-') ? 'Loading the Notes app…' : 'Reading serial output…';
  }
  try {
    await pendingPreview;
    const body = payload instanceof File ? await payload.arrayBuffer() : payload;
    const headers: Record<string, string> = { 'X-Tasc-Console': '1', 'X-Tasc-Revision': revision };
    if (digest) headers['X-Tasc-Digest'] = digest;
    const response = await fetch('/input/' + key, {
      method: 'POST', headers, body: key === 'save' ? note.value : body,
      signal: AbortSignal.timeout(switching ? 360000 : managing ? 120000 : 20000),
    });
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
      return;
    }
    if (!response.ok) throw new Error('No frame');
    if (key === 'inspect' && body instanceof ArrayBuffer) {
      review(await response.json(), body);
      return;
    }
    const frame: Frame = await response.json();
    const { pixels, boot, output: lines, note: text } = frame;
    display = frame.display;
    draw(pixels);
    active = { launcher: frame.launcher, core: frame.core, device: frame.device, package: frame.package, apps: frame.apps, access: frame.access, event: frame.event };
    revision = frame.revision;
    renderProfile(frame.device);
    renderApps(active);
    output.textContent = [...boot, ...lines].join('\n');
    output.scrollTop = output.scrollHeight;
    const editing = Boolean(active.package) && typeof text === 'string';
    page = frame.runtime.page;
    home = page === 'Home';
    selection = frame.runtime.selection;
    splash = page === 'Splash';
    const screenName = active.event?.ui?.title ?? page;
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
    state.textContent = 'QEMU connected · ' + (active.core === 'rust' ? 'Rust' : 'TinyGo') + ' Core'
      + ' · ' + screenName + (frame.runtime.saved ? '' : ' · Power settings not saved')
      + (display.saved ? '' : ' · Display settings not saved');
    if (key === 'copy' && frame.clipboard) {
      try {
        await navigator.clipboard.writeText(frame.clipboard);
        state.textContent = active.event?.id === 'contacts' ? 'Number copied on device and computer.'
          : 'Copied ' + frame.clipboard + ' on device and computer.';
      } catch { window.prompt('Copied on device. Copy this value to your computer', frame.clipboard); }
    }
    if (active.event?.error) state.textContent = 'App command failed. Check access and input.';
    if (!active.event && page === 'Timer') state.textContent = 'Install an event app from App Manager to use this slot.';
    if (managing) {
      clearPreview();
      if (key === 'launch') manager.close();
      else managerStatus.textContent = key === 'remove'
        ? 'Removed ' + payload + '. Your saved note is unchanged.'
        : (key === 'install' ? 'Installed ' : 'Updated ') + (active.event?.id ?? active.package!.id) + ' · Read only';
    }
  } catch {
    if (key === 'inspect') {
      managerStatus.textContent = 'Could not inspect this file. Check the file and the QEMU connection.';
      return;
    }
    active = undefined;
    state.textContent = switching ? 'Core change unconfirmed. Press Home to reconnect.'
      : key === 'save' || key === 'clear'
      ? 'Write unconfirmed. Keep a copy and check QEMU.'
      : 'No frame received. Check QEMU and press Home.';
    if (managing) managerStatus.textContent = 'Change unconfirmed. Close App Manager and press Home to check the device.';
  } finally {
    busy = false;
    updateControls();
  }
}

dataAccess.onclick = () => guestInput(active?.event?.access === 'write' ? 'event-read' : 'event-write');
timerAccess.onclick = () => send(active?.event?.access === 'write' ? 'event-read' : 'event-write');
window.setInterval(() => {
  if (active?.event?.running && !manager.open && !busy && !document.hidden) void send('frame');
}, 1000);
for (const button of buttons) button.addEventListener('click', () => send(button.dataset.key!));
// The UART allows one request at a time. Preserve rapid keystrokes while
// discarding queued input after a session change or an app exit.
let guestQueue = Promise.resolve();
function queueGuest(request: (ui: GuestUI) => Promise<void> | undefined) {
  const guest = active?.event;
  const core = active?.core;
  guestQueue = guestQueue.then(async () => {
    if (!manager.open && active?.event?.ui && active.core === core && active.event.id === guest?.id)
      await request(active.event.ui);
  });
}
function guestInput(command: string, value?: string) {
  queueGuest(() => send(command, value));
}

// Resolve each key against the last acknowledged frame. A fast typist can
// already be entering the phone number while Name is still on the display.
function contactKey(key: string, textOnly = false) {
  if (active?.event?.id !== 'contacts') return;
  queueGuest(ui => {
    const editing = contactField(ui);
    const confirming = ui.caption.startsWith('Delete?');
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
    if ((editing || confirming) && key === 'Enter') return press('K');
    if ((editing || confirming || ui.caption.startsWith('*')) && key === 'Escape') return press('X');
    if (!editing && !confirming && (key === 'ArrowLeft' || key === 'ArrowRight'))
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
    contactKey('Backspace');
  }
});
contactInput.addEventListener('input', event => {
  if (event instanceof InputEvent && event.isComposing) return;
  if (contactInput.value) contactKey(contactInput.value, true);
  contactInput.value = '';
});

function pasteNumber(input: string) {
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
  if (manager.open || !active?.event?.ui || active.event.id === 'ledger' || !event.clipboardData) return;
  event.preventDefault();
  const text = event.clipboardData.getData('text/plain');
  if (active.event.id === 'contacts') contactKey(text, true);
  else pasteNumber(text);
});

canvas.addEventListener('click', async event => {
  if (manager.open || !active || (busy && !active.event?.ui)) return;
  const bounds = canvas.getBoundingClientRect();
  const x = Math.floor((event.clientX - bounds.left) * canvas.width / bounds.width);
  const y = Math.floor((event.clientY - bounds.top) * canvas.height / bounds.height);
  if (['Settings', 'Power', 'Device', 'Sleep'].includes(page)) {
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
  if (manager.open || event.isComposing || event.repeat) return;
  if (page === 'Sleep' && !event.ctrlKey && !event.metaKey && !['Tab', 'Shift', 'Alt', 'Control', 'Meta'].includes(event.key)) {
    event.preventDefault();
    void send('wake');
    return;
  }
  if (event.altKey && !event.ctrlKey && !event.metaKey) {
    const altKey = event.code || event.key;
    const action = altKey === 'Enter' ? 'home' : altKey === 'Backspace' ? 'back'
      : (['Home', 'Settings', 'Power', 'Device'].includes(page) || active?.event) && (altKey === 'KeyE' || altKey === 'Digit2') ? 'up'
      : (['Home', 'Settings', 'Power', 'Device'].includes(page) || active?.event) && (altKey === 'KeyX' || altKey === 'Digit8') ? 'down' : undefined;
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
    if (active.event.id === 'contacts' && !/^[#*]\d\d /.test(active.event.ui.caption)) return;
    event.preventDefault();
    guestInput('copy');
    return;
  }
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  if (home && event.key.toLowerCase() === 'n') {
    event.preventDefault();
    notes.click();
    return;
  }
  if (event.key === 'Enter' && event.target instanceof Element && event.target.matches('button,summary')) return;
  const ui = active?.event?.ui;
  if (ui) {
    if (active?.event?.id === 'contacts') {
      if (event.key.length === 1 || event.key === 'Backspace' || navigate('Timer', { source: 'keyboard', key: event.key })) {
        event.preventDefault();
        // A recent click on Enable saving can still own keyboard focus.
        // Return it to the device before Enter can toggle that grant.
        if (event.target instanceof Element && event.target.matches('button,summary'))
          canvas.focus({ preventScroll: true });
        contactKey(event.key);
      }
      return;
    }
    const aliases = new Map([['Backspace', 'B'], ['Delete', 'C'], [',', '.']]);
    const typed = event.key.length === 1 && !ui.actions.includes(event.key) && ui.actions.includes(event.key.toLowerCase())
      ? event.key.toLowerCase() : event.key;
    const key = typed.length === 1 && ui.actions.includes(typed)
      ? typed : aliases.get(typed) ?? typed.toUpperCase();
    const action = key.length === 1 && ui.actions.includes(key)
      ? 'key-' + key.charCodeAt(0)
      : (active?.event?.id !== 'ledger'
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
send('home');
