// SPDX-License-Identifier: MPL-2.0
import { downloadName, mediaKey, mount, replaceMedium, type Cartridge, type Device } from './cartridge.ts';
import { createMedium, decodeMedium, encodeMedium, from64, to64, validateOptions,
  MAX_FILE_BYTES, MAX_MEDIA_BYTES, type MediaFile } from '../media.ts';
import { downloadApps } from './organizer.ts';
import { isDevice } from '../devices.ts';
import { secureOverhead } from '../secure.ts';
import type { Protection } from './protected-panel.ts';

const element = (id: string) => document.getElementById(id)!;
const button = (id: string) => element(id) as HTMLButtonElement;
const input = (id: string) => element(id) as HTMLInputElement;

// Browser locks are released by the user agent when the tab disappears.
export function acquire() {
  if (!navigator.locks) throw Error('Cartridges need browser locks. Use HTTPS or localhost.');
  return new Promise<() => void>((resolve, reject) => {
    void navigator.locks.request(mediaKey, { ifAvailable: true }, lock => {
      if (!lock) throw Error('Cartridge in use. Eject it in the other tab first.');
      return new Promise<void>(unlock => resolve(unlock));
    }).catch(reject);
  });
}

function download(name: string, bytes: Uint8Array<ArrayBuffer>) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

export function attachCartridge(canChange: () => boolean, restart: () => Promise<void>, launch: (line: string) => void, protection?: Protection) {
  const panel = element('cartridge-lab') as HTMLDetailsElement;
  if (location.hash === '#cartridge-lab') panel.open = true;
  const message = element('card-message');
  const devices = panel.querySelectorAll<HTMLButtonElement>('[data-device]');
  const files = element('card-files');
  const toggle = button('card-toggle');
  const upload = input('card-image');
  const attachment = input('card-file');
  let active: Device = protection?.device ?? 'A';
  let card: Cartridge | undefined;
  let release: (() => void) | undefined;
  let pending = false;
  let loading = false;

  function controls() {
    const busy = loading || pending;
    if (protection) {
      element('card-protection').hidden = !!card;
      protection.controls(busy);
      protection.picker.disabled = busy || !!card;
    }
    for (const el of devices) {
      const current = el.dataset.device === active;
      el.setAttribute('aria-pressed', String(current));
      el.disabled = busy || !!card || current;
    }
    element('card-state').textContent = active + ' · ' + (card ? card.options.readOnly ? 'Read only' : 'Inserted' : 'Empty slot');
    (element('card-options') as HTMLFieldSetElement).disabled = busy || !!card;
    toggle.textContent = protection?.guest ? 'Eject and end session' : card ? 'Eject' :
      protection && button('card-generate').hidden ? 'Unlock cartridge' : 'Insert cartridge';
    toggle.disabled = busy;
    button('card-import').disabled = !!card || busy;
    button('card-export').disabled = busy;
    element('card-content').hidden = !card;
    for (const el of panel.querySelectorAll<HTMLButtonElement>('#card-content button'))
      el.disabled = busy || !!(card?.options.readOnly && (el.dataset.add || el.dataset.remove));
  }

  async function run(task: () => void | Promise<void>) {
    if (pending || loading) return;
    pending = true;
    controls();
    try { await task(); await protection?.flush(); }
    catch (error) {
      message.textContent = error instanceof DOMException && error.name === 'QuotaExceededError'
        ? 'Browser storage full. The last saved cartridge is unchanged.'
        : error instanceof Error ? error.message : 'Cartridge operation failed.';
    } finally { pending = false; controls(); }
  }

  function showFiles() {
    files.replaceChildren();
    if (!card) return;
    for (const [i, file] of card.medium.files.entries()) {
      const item = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = file.name + ' · ' + file.kind;
      const save = document.createElement('button');
      save.textContent = 'Download';
      save.setAttribute('aria-label', 'Download ' + file.name);
      save.hidden = !!protection;
      save.onclick = () => run(() => {
        if (protection) return;
        card?.check();
        download(downloadName(file), from64(file.data));
      });
      const remove = document.createElement('button');
      remove.textContent = 'Remove';
      remove.dataset.remove = file.name;
      remove.setAttribute('aria-label', 'Remove ' + file.name);
      remove.onclick = () => run(() => {
        if (!card || !confirm('Remove ' + file.name + ' from this cartridge?')) return;
        card.saveFiles(card.medium.files.filter((_, n) => n !== i));
        showFiles();
      });
      item.append(label, save, remove);
      files.append(item);
    }
  }

  function eject() {
    card?.eject();
    card = undefined;
    files.replaceChildren();
    attachment.value = '';
    release?.();
    release = undefined;
  }
  function saved() {
    if (!card) return;
    const medium = card.medium;
    message.textContent = 'Cartridge ' + medium.id.slice(0, 8) +
      ' · Revision ' + medium.generation + '. Eject before switching devices.';
    element('card-contacts-panel').hidden = !card.options.contacts;
    if (card.options.contacts) {
      button('card-download-contacts').hidden = !!protection || !medium.databases?.contacts;
      element('card-contacts-status').textContent = card.options.readOnly
        ? 'Read-only cartridge. Browse or search contacts.'
        : medium.databases?.contacts ? 'SQLite on cartridge · Up to 64 contacts.'
        : 'Saving a contact creates a database on the cartridge. Local contacts stay on this device.';
    }
    element('card-calculator').hidden = !card.options.database;
    if (card.options.database) {
      button('card-download-database').hidden = !!protection || !medium.databases?.calculator;
      element('card-database-status').textContent = card.options.readOnly
        ? 'Read-only cartridge. New results will not be saved.'
        : medium.databases?.calculator ? 'SQLite on cartridge · Last 10 operations.'
        : 'First calculation creates a new database on the cartridge. Your local history stays on this device.';
    }
  }

  button('card-download-contacts').onclick = () => run(() => {
    if (protection || !card?.options.contacts) return;
    const image = card.medium.databases?.contacts;
    if (image) download('contacts.sqlite', from64(image));
  });

  button('card-download-database').onclick = () => run(() => {
    if (protection || !card?.options.database) return;
    const image = card.medium.databases?.calculator;
    if (image) download('calculator.sqlite', from64(image));
  });

  toggle.onclick = () => run(async () => {
    if (card) {
      if (!canChange()) return;
      if (protection?.guest) return protection.lock();
      await protection?.closeCard();
      eject();
      message.textContent = 'Ejected. Local apps and data are active. Choose another device or export this cartridge.';
    } else {
      const options = { apps: input('card-apps').checked, note: input('card-note').checked,
        organizer: input('card-organizer').checked, database: input('card-database').checked,
        contacts: input('card-contacts').checked, readOnly: input('card-readonly').checked };
      validateOptions(options);
      const unlock = await acquire();
      try {
        const storage = protection ? (await protection.openCard()).volume.store : localStorage;
        let snapshot = storage.getItem(mediaKey);
        if (snapshot === null) {
          const medium = await createMedium(await downloadApps());
          snapshot = replaceMedium(storage, null, medium);
          await protection?.flush();
        } else await encodeMedium(JSON.parse(snapshot));
        if (!canChange()) return;
        card = mount(storage, snapshot, options, saved);
        release = unlock;
      } finally {
        if (!card) {
          unlock();
          await protection?.closeCard();
        }
      }
      element('card-source').textContent = options.apps
        ? 'Run directly from the cartridge. No device slot used.'
        : 'Using local copies. Install missing apps in Organizer packages.';
      showFiles();
      saved();
    }
    await restart();
  });
  if (protection) protection.picker.onchange = () => {
    const next = protection.picker.value;
    protection.picker.value = active;
    if (isDevice(next) && next !== active && !card && canChange()) void protection.lock(next);
  };
  for (const el of devices) el.onclick = () => run(async () => {
    if (card || !canChange()) return;
    if (protection) return protection.lock(el.dataset.device as Device);
    active = el.dataset.device as Device;
    message.textContent = 'Device ' + active + ' · Local apps and data are active.';
    await restart();
  });
  for (const el of panel.querySelectorAll<HTMLButtonElement>('[data-open]'))
    el.onclick = () => { if (card) launch(el.dataset.open!); };

  button('card-export').onclick = () => run(async () => {
    if (protection) {
      await protection.flush();
      download('protected.tascart', protection.export());
      message.textContent = 'Encrypted cartridge exported. Keep the recovery code separately.';
      return;
    }
    const snapshot = localStorage.getItem(mediaKey);
    if (!snapshot) throw Error('Insert a cartridge first.');
    const medium = JSON.parse(snapshot);
    const bytes = await encodeMedium(medium);
    if (localStorage.getItem(mediaKey) !== snapshot) throw Error('Cartridge changed. Export again.');
    download('tasc-' + medium.id.slice(0, 8) + '-r' + medium.generation + '.tascart', bytes);
    message.textContent = 'Exported revision ' + medium.generation + '. Keep this unencrypted file private.';
  });
  button('card-import').onclick = () => upload.click();
  upload.onchange = () => run(async () => {
    const file = upload.files?.[0];
    upload.value = '';
    if (!file || card) return;
    if (file.size > MAX_MEDIA_BYTES + (protection ? secureOverhead : 0)) throw Error('Cartridge exceeds 3 MiB.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const unlock = await acquire();
    try {
      const opened = await protection?.openCard(bytes);
      const medium = opened ? opened.medium! : await decodeMedium(bytes);
      const storage = opened ? opened.volume.store : localStorage;
      const stored = storage.getItem(mediaKey);
      if (stored) {
        const old = JSON.parse(stored);
        if (old.id === medium.id && (old.generation > medium.generation ||
            old.generation === medium.generation && stored !== JSON.stringify(medium)))
          throw Error('Older or conflicting revision. Export the current cartridge before resolving differences.');
        if (stored === JSON.stringify(medium)) { message.textContent = 'This cartridge is already available.'; return; }
        if (!confirm('Replace the browser cartridge with ' + file.name + '? Export the current cartridge first if you need to keep it.')) return;
      }
      replaceMedium(storage, stored, medium);
      await protection?.flush();
      message.textContent = 'Imported revision ' + medium.generation + '. Choose Insert cartridge.';
    } finally { unlock(); await protection?.closeCard(); }
  });

  for (const el of panel.querySelectorAll<HTMLButtonElement>('[data-add]')) el.onclick = () => {
    attachment.dataset.kind = el.dataset.add;
    attachment.accept = el.dataset.add === 'photo' ? 'image/*' : el.dataset.add === 'database' ? '.sqlite,.sqlite3,.db' : '';
    attachment.click();
  };
  attachment.onchange = () => run(async () => {
    const file = attachment.files?.[0];
    attachment.value = '';
    if (!card || !file) return;
    if (file.size > MAX_FILE_BYTES) throw Error('Files must be at most 1.5 MiB.');
    const data = to64(new Uint8Array(await file.arrayBuffer()));
    const kind = attachment.dataset.kind as MediaFile['kind'];
    card.saveFiles([...card.medium.files, { name: file.name, data, kind }]);
    showFiles();
  });

  // Prevent a page revived from the back/forward cache using an old mount.
  window.addEventListener('pagehide', event => {
    if (!card) return;
    eject();
    if (event.persisted) window.addEventListener('pageshow', () => location.reload(), { once: true });
  });

  if (protection?.guestCard) {
    const storage = protection.guestCard.store;
    const snapshot = storage.getItem(mediaKey);
    if (!snapshot) throw Error('Authenticated cartridge unavailable.');
    const options = { apps: true, note: true, organizer: true, database: true, contacts: true, readOnly: false };
    card = mount(storage, snapshot, options, saved);
    for (const id of ['apps', 'note', 'organizer', 'database', 'contacts']) input('card-' + id).checked = true;
    input('card-readonly').checked = false;
    panel.open = true;
    button('card-import').hidden = true;
    element('card-source').textContent = 'Running from the cartridge. Private device locked.';
    showFiles();
    saved();
  }
  controls();
  return {
    get device() { return active; },
    get card() { return card; },
    setBusy(busy: boolean) { loading = busy; controls(); },
  };
}
