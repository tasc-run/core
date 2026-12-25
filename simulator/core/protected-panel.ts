// SPDX-License-Identifier: MPL-2.0
import { MAX_MEDIA_BYTES, to64 } from '../media.ts';
import { createCode, parseKey, secureOverhead } from '../secure.ts';
import { acquire } from './cartridge-panel.ts';
import { deviceSlots, encryptedCopy, openGuest, openVolume, protectedName, readCartridge, type Volume } from './protected.ts';
import { deviceDomain, isDevice, type Device } from '../devices.ts';

const element = (id: string) => document.getElementById(id)!;
const button = (id: string) => element(id) as HTMLButtonElement;
const input = (id: string) => element(id) as HTMLInputElement;

function setupCode(prefix: string) {
  const field = input(prefix + '-code');
  const generate = button(prefix + '-generate');
  const clear = () => { field.value = ''; field.type = 'password'; };
  clear();
  generate.onclick = () => {
    field.value = createCode();
    field.type = 'text';
    field.focus();
    field.select();
  };
  field.oninput = () => { field.type = 'password'; };
  window.addEventListener('pagehide', clear);
  return { field, generate, clear };
}

// Keep only a temporary comparison value to prevent using the device's key
// for removable media. Never write it, or a code, into the URL or storage.
async function fingerprint(code: string) {
  const bytes = new TextEncoder().encode(code.trim().toLowerCase());
  try { return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)); }
  finally { bytes.fill(0); }
}

function populatePicker(select: HTMLSelectElement, device: Device) {
  const { saved, unused } = deviceSlots(localStorage);
  select.replaceChildren();
  for (const [label, ids] of [['Private profiles', saved], ['Unused slots', unused]] as const) {
    if (!ids.length) continue;
    const group = document.createElement('optgroup');
    group.label = label;
    for (const id of ids) group.append(new Option('Device ' + id, id));
    select.append(group);
  }
  select.value = device;
  return unused[0];
}

export async function protectedPanel() {
  const params = new URLSearchParams(location.search);
  if (params.get('secure') !== '1') return;
  const requested = params.get('device');
  const device = isDevice(requested) ? requested : 'A';
  const domain = deviceDomain(device);
  const picker = element('secure-device') as HTMLSelectElement;
  const create = button('secure-create');
  const main = document.querySelector('main')!;
  const gate = element('secure-gate');
  const feedback = element('secure-feedback');
  const status = element('secure-status');
  const unlock = button('secure-unlock');
  const privateButton = button('secure-private');
  const guestButton = button('guest-unlock');
  const guestCode = input('guest-code');
  const guestImage = input('guest-image');
  function clearGuest() { guestCode.value = guestImage.value = ''; }
  clearGuest();
  window.addEventListener('pagehide', clearGuest);
  const code = setupCode('secure');
  const cartCode = setupCode('card');
  const other = element('secure-other') as HTMLAnchorElement;
  main.hidden = true;
  gate.hidden = false;
  const address = (id: Device, setup = false) => '?secure=1&device=' + id + (setup ? '&setup=1' : '') + location.hash;
  other.href = address(device === 'A' ? 'B' : 'A');
  other.textContent = 'Switch to Device ' + (device === 'A' ? 'B' : 'A');
  let fresh = false;
  try {
    if (!crypto.subtle || !navigator.locks) throw Error();
    const next = populatePicker(picker, device);
    picker.onchange = () => {
      if (isDevice(picker.value) && picker.value !== device) location.replace(address(picker.value));
    };
    create.hidden = !next;
    if (next) {
      create.textContent = 'Create device ' + next;
      create.onclick = () => {
        if (next !== device) return location.replace(address(next, true));
        if (element('secure-entry').hidden) privateButton.click();
        code.field.focus();
      };
    }
  } catch {
    picker.disabled = create.disabled = privateButton.disabled = guestButton.disabled = true;
    feedback.textContent = 'Secure mode needs HTTPS or localhost, browser storage and Web Locks.';
    throw Error('Secure storage unavailable');
  }
  element('secure-title').textContent = 'Device ' + device;
  privateButton.onclick = () => {
    const entry = element('secure-entry');
    entry.hidden = !entry.hidden;
    privateButton.setAttribute('aria-expanded', String(!entry.hidden));
    code.clear();
    feedback.textContent = '';
    if (entry.hidden) return;
    fresh = localStorage.getItem(protectedName(domain)) === null;
    code.generate.hidden = !fresh;
    unlock.textContent = fresh ? 'Create protected device' : 'Unlock';
    feedback.textContent = fresh ? 'Generate a fresh code and save it offline before continuing.' :
      'Enter the device code to unlock its private data.';
    code.field.focus();
  };
  if (params.get('setup') === '1') {
    history.replaceState(null, '', address(device));
    privateButton.click();
  }
  let guest = false;
  const ready = () => 'Device ' + device + (guest ? ' · Guest · Only cartridge changes persist' : ' · Encrypted at rest');
  let pending = 0;
  let failed = false;
  function report(state: 'saving' | 'saved' | 'failed') {
    if (failed) return;
    if (state === 'failed') {
      failed = true;
      main.hidden = true;
      gate.hidden = false;
      element('secure-title').textContent = 'Write unconfirmed';
      feedback.textContent = 'The encrypted save failed. Check free space and other tabs. Reload the last confirmed copy.';
      code.clear();
      cartCode.clear();
      clearGuest();
      element('secure-picker').hidden = privateButton.hidden = element('guest-entry').hidden = element('secure-entry').hidden = true;
      element('secure-retry').hidden = false;
      return;
    }
    pending += state === 'saving' ? 1 : -1;
    status.textContent = pending ? 'Saving encrypted changes…' : ready();
  }
  let release: (() => void) | undefined;
  let card: Volume | undefined;
  function busy(value: boolean) {
    picker.disabled = create.disabled = privateButton.disabled = guestButton.disabled = unlock.disabled = code.generate.disabled = value;
    guestCode.disabled = guestImage.disabled = code.field.disabled = value;
  }
  const session = await new Promise<{ volume: Volume; id?: Uint8Array }>(resolve => {
    guestButton.onclick = async () => {
      busy(true);
      try {
        const file = guestImage.files?.[0];
        if (file && file.size > MAX_MEDIA_BYTES + secureOverhead) throw Error('Cartridge exceeds 3 MiB.');
        const key = await parseKey(guestCode.value);
        const bytes = file && new Uint8Array(await file.arrayBuffer());
        release = await acquire();
        const opened = await openGuest(localStorage, key, report, bytes,
          () => confirm('Replace the current encrypted cartridge with this imported revision?'));
        card = opened.card;
        guest = true;
        resolve(opened);
      } catch (error) {
        release?.();
        release = undefined;
        if (!failed) feedback.textContent = error instanceof Error ? error.message : 'Unable to unlock this cartridge.';
        busy(false);
      }
    };
    guestCode.onkeydown = event => {
      if (event.key === 'Enter') { event.preventDefault(); guestButton.click(); }
    };
    unlock.onclick = async () => {
      busy(true);
      try {
        const text = code.field.value;
        const key = await parseKey(text);
        const id = await fingerprint(text);
        const volume = await new Promise<Volume>((accept, reject) => {
          void navigator.locks.request(protectedName(domain), { ifAvailable: true }, async lock => {
            if (!lock) throw Error('This device is open in another tab. Lock it there first.');
            const current = localStorage.getItem(protectedName(domain));
            if (fresh !== (current === null)) throw Error('Device changed. Reload this page.');
            const opened = await openVolume(localStorage, domain, key, report);
            await opened.flush();
            accept(opened);
            await new Promise<void>(done => { release = done; });
          }).catch(reject);
        });
        code.clear();
        resolve({ volume, id });
      } catch (error) {
        if (!failed) feedback.textContent = error instanceof Error ? error.message : 'Unable to unlock this device.';
        busy(false);
      }
    };
    code.field.onkeydown = event => {
      if (event.key === 'Enter') { event.preventDefault(); unlock.click(); }
    };
  });
  clearGuest();
  code.clear();
  gate.hidden = true;
  main.hidden = false;
  element('secure-link').hidden = true;
  // Reuse the gate picker while unlocked. Standard mode keeps its A/B buttons.
  picker.id = 'card-device';
  picker.setAttribute('aria-label', 'Switch device');
  picker.onchange = null;
  populatePicker(picker, device);
  element('standard-devices').replaceWith(picker);
  element('wake-help').textContent = 'Sleep locks this device. Enter the device code to unlock it again.';
  element('secure-active').hidden = false;
  element('card-intro').textContent = 'Use a separate random code for the cartridge. Save it offline before insertion. Enter it for each insertion or import. Only encrypted exports are available.';
  if (guest) {
    element('secure-lock').textContent = 'End guest session';
    element('wake-help').textContent = 'Sleep ends this guest session.';
    element('card-intro').textContent = 'Guest session. Apps, note, agenda, Calculator history and Contacts use this encrypted cartridge. Everything else is temporary.';
  }
  status.textContent = ready();
  let exported: string | undefined;
  let closing = false;
  window.addEventListener('beforeunload', event => { if (pending && !failed) event.preventDefault(); });
  window.addEventListener('pagehide', event => {
    main.hidden = true;
    session.volume.close();
    card?.close();
    release?.();
    if (event.persisted) window.addEventListener('pageshow', () => location.reload(), { once: true });
  });
  async function lock(destination: Device = device) {
    if (closing) return;
    closing = true;
    main.hidden = true;
    try {
      await card?.flush();
      await session.volume.flush();
      if (destination === device) location.reload();
      else location.replace(address(destination));
    } catch { report('failed'); }
  }
  async function openCard(imported?: Uint8Array) {
    if (!session.id) throw Error('End this guest session to change cartridges.');
    const text = cartCode.field.value;
    const key = await parseKey(text);
    const id = await fingerprint(text);
    if (session.id.every((b, i) => b === id[i])) throw Error('Use a different recovery code for the cartridge.');
    const medium = imported ? await readCartridge(imported, key) : undefined;
    let volume: Volume;
    try {
      volume = await openVolume(localStorage, 'cartridge', key, report);
    } catch (error) {
      // Only a separately authenticated import can replace a locked volume.
      // Keep the old ciphertext until the new checkpoint commits successfully.
      if (!medium) throw error;
      if (!exported || localStorage.getItem(protectedName('cartridge')) !== exported)
        throw Error('Different cartridge code. Export the current encrypted cartridge first, then import again.');
      if (!confirm('Verify that your encrypted backup has been saved. Replace the locked cartridge with this imported copy?'))
        throw Error('Import cancelled. Existing cartridge unchanged.');
      volume = await openVolume(localStorage, 'cartridge', key, report, exported);
    }
    cartCode.clear();
    card = volume;
    return { volume, medium };
  }
  async function closeCard() {
    await card?.flush();
    card?.close();
    card = undefined;
    cartCode.clear();
  }
  return {
    device, picker, guest, guestCard: guest ? card : undefined, store: session.volume.store, lock, openCard, closeCard,
    get closing() { return closing; },
    flush: () => card?.flush(),
    export() {
      const bytes = encryptedCopy(localStorage);
      exported = to64(bytes);
      return bytes;
    },
    controls(busy: boolean) {
      cartCode.generate.hidden = localStorage.getItem(protectedName('cartridge')) !== null;
      cartCode.field.disabled = cartCode.generate.disabled = busy;
    },
  };
}

export type Protection = Awaited<ReturnType<typeof protectedPanel>>;
