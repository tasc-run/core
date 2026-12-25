// SPDX-License-Identifier: MPL-2.0
import { to64 } from '../media.ts';
import { createCode, parseKey } from '../secure.ts';
import { encryptedCopy, openVolume, protectedName, readCartridge, type Volume } from './protected.ts';
import type { Device } from './cartridge.ts';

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

export async function protectedPanel() {
  const params = new URLSearchParams(location.search);
  if (params.get('secure') !== '1') return;
  const device: Device = params.get('device') === 'B' ? 'B' : 'A';
  const domain = device === 'A' ? 'device-a' : 'device-b';
  const main = document.querySelector('main')!;
  const gate = element('secure-gate');
  const feedback = element('secure-feedback');
  const status = element('secure-status');
  const unlock = button('secure-unlock');
  const code = setupCode('secure');
  const cartCode = setupCode('card');
  const other = element('secure-other') as HTMLAnchorElement;
  main.hidden = true;
  gate.hidden = false;
  other.href = '?secure=1&device=' + (device === 'A' ? 'B' : 'A');
  other.textContent = 'Switch to Device ' + (device === 'A' ? 'B' : 'A');
  let fresh = false;
  try {
    if (!crypto.subtle || !navigator.locks) throw Error();
    fresh = localStorage.getItem(protectedName(domain)) === null;
  } catch {
    code.field.disabled = unlock.disabled = code.generate.disabled = true;
    feedback.textContent = 'Secure mode needs HTTPS or localhost, browser storage and Web Locks.';
    throw Error('Secure storage unavailable');
  }
  element('secure-title').textContent = (fresh ? 'Set up' : 'Unlock') + ' Device ' + device;
  code.generate.hidden = !fresh;
  unlock.textContent = fresh ? 'Create protected device' : 'Unlock';
  feedback.textContent = fresh ? 'Generate a fresh code and save it offline before continuing.' :
    'Enter the device code to unlock its private data.';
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
      element('secure-entry').hidden = true;
      element('secure-retry').hidden = false;
      return;
    }
    pending += state === 'saving' ? 1 : -1;
    status.textContent = pending ? 'Saving encrypted changes…' : 'Device ' + device + ' · Encrypted at rest';
  }
  let release: (() => void) | undefined;
  const session = await new Promise<{ volume: Volume; id: Uint8Array }>(resolve => {
    unlock.onclick = async () => {
      unlock.disabled = code.generate.disabled = true;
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
      } finally { unlock.disabled = code.generate.disabled = false; }
    };
    code.field.onkeydown = event => {
      if (event.key === 'Enter') { event.preventDefault(); unlock.click(); }
    };
  });
  gate.hidden = true;
  main.hidden = false;
  element('secure-link').hidden = true;
  element('wake-help').textContent = 'Sleep locks this device. Enter the device code to unlock it again.';
  element('secure-active').hidden = false;
  element('card-intro').textContent = 'Use a separate random code for the cartridge. Save it offline before insertion. Enter it for each insertion or import. Only encrypted exports are available.';
  status.textContent = 'Device ' + device + ' · Encrypted at rest';
  let card: Volume | undefined;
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
      else location.replace('?secure=1&device=' + destination + location.hash);
    } catch { report('failed'); }
  }
  async function openCard(imported?: Uint8Array) {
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
    device, store: session.volume.store, lock, openCard, closeCard,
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
