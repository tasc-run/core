// SPDX-License-Identifier: MPL-2.0
type Core = 'rust' | 'tinygo';
type App = { id: string; revision: number; requested: string[] };
type Inspection = App & { digest: string; bytes: number };
type Device = { core: Core; package: App | null; apps: (App & { active: boolean; bundled: boolean })[]; access: 'read' | 'write' };
type Frame = Device & { pixels: string; boot: string[]; output: string[]; revision: string; note?: string };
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
const keys: Record<string, string> = { ArrowUp: 'up', ArrowDown: 'down', Enter: 'open', Escape: 'back' };
const buttons = [...document.querySelectorAll<HTMLButtonElement>('main [data-key]')];
const selectors = buttons.filter(button => button.hasAttribute('aria-pressed'));
let active: Device | undefined;
let candidate: { action: 'install' | 'update'; info: Inspection; bytes: ArrayBuffer } | undefined;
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
  note.readOnly = busy || !active?.package || active.access !== 'write';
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

function clearPreview() {
  candidate = undefined;
  file.value = '';
  preview.hidden = true;
  preview.querySelector('details')!.open = false;
}

function renderApps(device: Device) {
  const pkg = device.package;
  document.querySelector('#current-app')!.textContent = pkg
    ? pkg.id + ' · rev ' + pkg.revision : device.apps.length ? 'No active app' : 'No apps installed';
  document.querySelector('#app-hint')!.textContent = !pkg
    ? 'Open App Manager and choose a trusted .tasc file to install Notes.'
    : pkg.requested.includes('write') ? 'Each app has its own access to the shared note.'
    : 'This package only requests read access to the shared note.';
  access.hidden = !pkg;
  const bundled = device.apps.filter(app => app.bundled);
  accessLabel.textContent = (pkg && bundled.some(app => app.active) && shortcutNames.get(pkg.id) || 'Note') + ' access';
  for (const button of shortcuts.querySelectorAll('button')) {
    button.hidden = !bundled.some(app => app.id === 'notes-' + button.dataset.key!.slice(4));
  }
  shortcuts.hidden = !shortcuts.querySelector('button:not([hidden])');
  document.querySelector('#app-count')!.textContent = device.apps.length + ' / 8 slots';
  installed.replaceChildren();
  for (const app of device.apps) {
    const row = document.createElement('li');
    row.dataset.active = String(app.active);
    const label = document.createElement('span');
    label.textContent = app.id;
    const meta = document.createElement('small');
    meta.textContent = app.revision ? 'Rev ' + app.revision + (app.active ? ' · Active' : '') : 'Unreadable';
    label.append(meta);
    row.append(label);
    for (const action of app.active || !app.revision ? ['remove'] : ['launch', 'remove']) {
      const button = document.createElement('button');
      button.dataset[action] = app.id;
      button.textContent = action === 'launch' ? 'Launch' : 'Remove';
      button.setAttribute('aria-label', button.textContent + ' ' + app.id);
      button.addEventListener('click', () => send(action, app.id));
      row.append(button);
    }
    installed.append(row);
  }
}

function updateControls() {
  for (const button of buttons) button.disabled = busy;
  for (const button of selectors) {
    const key = button.dataset.key!;
    const running = key === 'boot-' + active?.core ||
      (key.startsWith('app-') && active?.package?.id === 'notes-' + key.slice(4)) ||
      (Boolean(active?.package) && key === 'access-' + active?.access);
    button.setAttribute('aria-pressed', String(running));
    button.disabled = busy || running || !active || (key === 'access-write' && !active.package?.requested.includes('write'));
  }
  openManager.disabled = busy || !active;
  notes.disabled = busy || !active?.package;
  for (const button of manager.querySelectorAll('button')) {
    button.disabled = busy || (!active && button.id !== 'close-manager');
  }
  apply.disabled = busy || !active || !candidate;
  updateEditor();
}

function review(info: Inspection, bytes: ArrayBuffer) {
  const previous = active!.apps.find(app => app.id === info.id);
  const action = previous ? 'update' : 'install';
  document.querySelector('#package-name')!.textContent = info.id;
  const revision = previous ? previous.revision + ' → ' + info.revision : String(info.revision);
  document.querySelector('#package-info')!.textContent = 'Revision ' + revision + ' · ' + info.bytes +
    ' bytes · Requests ' + (info.requested.includes('write') ? 'read and write' : 'read only');
  document.querySelector('#digest')!.textContent = info.digest;
  apply.textContent = previous ? 'Update' : 'Install';
  preview.hidden = false;
  if (previous?.revision === 0) {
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
manager.addEventListener('close', clearPreview);
choose.addEventListener('click', () => file.click());
file.addEventListener('change', () => {
  const selected = file.files?.[0];
  clearPreview();
  if (!selected) return;
  if (!/\.tasc$/i.test(selected.name) || selected.size < 88 || selected.size > 65616) {
    managerStatus.textContent = 'Choose a .tasc file between 88 and 65,616 bytes.';
    return;
  }
  send('inspect', selected);
});
apply.addEventListener('click', () => {
  if (!candidate) return;
  const { action, info, bytes } = candidate;
  if (confirm(apply.textContent + ' ' + info.id + ' revision ' + info.revision +
    '? Only continue if you trust this file. It will start now and can read your shared note.')) {
    send(action, bytes, info.digest);
  }
});

async function send(key: string, payload?: string | File | ArrayBuffer, digest?: string) {
  if (busy) return;
  const switching = key.startsWith('boot-');
  const managing = manager.open;
  if (key === 'access-write') {
    if (!active?.package?.requested.includes('write')) return;
    const { id } = active.package;
    const name = active.apps.some(app => app.active && app.bundled) ? 'Notes (' + shortcutNames.get(id) + ')' : id;
    if (!confirm('Allow ' + name + ' to edit and delete the shared note? This device will remember your choice.')) return;
  }
  if (key === 'remove' && !confirm('Remove ' + payload + ' from this device? Your saved note will stay.')) return;
  if (key === 'save' && save.disabled) return;
  if (key === 'clear') {
    if (clear.disabled || !confirm('Delete the saved note and discard any edits?')) return;
  } else if (key !== 'save' && key !== 'inspect' && dirty() && !confirm('Discard unsaved edits?')) return;
  busy = true;
  updateControls();
  if (managing) {
    managerStatus.textContent = key === 'inspect' ? 'Checking package…' : 'Updating the device…';
  } else {
    state.textContent = switching ? 'Building and starting the selected Core…'
      : key.startsWith('access-') ? 'Saving access on the device…'
      : key.startsWith('app-') ? 'Loading the Notes app…' : 'Reading serial output…';
  }
  try {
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
    draw(pixels);
    active = { core: frame.core, package: frame.package, apps: frame.apps, access: frame.access };
    revision = frame.revision;
    renderApps(active);
    output.textContent = [...boot, ...lines].join('\n');
    output.scrollTop = output.scrollHeight;
    const editing = Boolean(active.package) && typeof text === 'string';
    if (editing && editor.hidden) serial.open = false;
    if (!editing && !editor.hidden) serial.open = true;
    document.querySelector<HTMLElement>('#navigation')!.hidden = editing;
    editor.hidden = !editing;
    saved = note.value = editing ? text! : '';
    state.textContent = 'QEMU connected · ' + (active.core === 'rust' ? 'Rust' : 'TinyGo') + ' Core';
    if (managing) {
      clearPreview();
      if (key === 'launch') manager.close();
      else managerStatus.textContent = key === 'remove'
        ? 'Removed ' + payload + '. Your saved note is unchanged.'
        : (key === 'install' ? 'Installed ' : 'Updated ') + active.package!.id + ' · Read only';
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

for (const button of buttons) button.addEventListener('click', () => send(button.dataset.key!));
document.addEventListener('keydown', event => {
  if (manager.open || event.isComposing || event.repeat) return;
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
