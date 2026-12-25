// SPDX-License-Identifier: MPL-2.0
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fsyncSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { sendBlocks } from './console.mjs';

const container = import.meta.dirname === '/emulator';
const { appIds, databaseIds, createMedium, validateOptions, decodeMedium, encodeMedium, MAX_MEDIA_BYTES } =
  await import(container ? '/simulator/media.ts' : '../../simulator/media.ts');
const { sealBytes, openBytes, secureOverhead, parseKey } =
  await import(container ? '/simulator/secure.ts' : '../../simulator/secure.ts');
export { MAX_MEDIA_BYTES, parseKey, secureOverhead };

// Keep the original Calculator switch compatible with TASCART/2 monitor clients.
export function selectedDatabase(options, id) {
  return databaseIds.includes(id) && !!options?.[id === 'calculator' ? 'database' : id];
}

function read(path) {
  try {
    if (statSync(path).size > MAX_MEDIA_BYTES + secureOverhead) throw Error('Oversized cartridge');
    return readFileSync(path);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
function unchanged(path, expected) {
  const current = read(path);
  if (expected ? !current?.equals(expected) : current !== null) throw Error('Cartridge changed outside this session');
}
function flush(path) {
  const fd = openSync(path, constants.O_RDONLY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// The monitor serializes UART requests under its existing per-screen lock.
// A replacement is published only after staging and verifying the entire image.
function publish(path, expected, bytes, backup = false) {
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600, flush: true });
    if (!bytes.equals(readFileSync(temp))) throw Error('Cartridge verification failed');
    unchanged(path, expected);
    if (backup && expected) {
      writeFileSync(path + '.' + randomUUID() + '.bak', expected, { flag: 'wx', mode: 0o600, flush: true });
    }
    renameSync(temp, path);
    flush(dirname(path));
    unchanged(path, bytes);
  } finally { rmSync(temp, { force: true }); }
}

function factory() {
  const files = appIds.map(id => {
    const bytes = readFileSync(new URL((container ? '/examples/' : '../../examples/') + id + '/dist/' + id + '.tasc', import.meta.url));
    return Uint8Array.from(bytes).buffer;
  });
  return createMedium(files);
}
async function sendFile(device, id, bytes, app = false) {
  const pin = app ? bytes.subarray(-32).toString('hex') : createHash('sha256').update(bytes).digest('hex');
  await device.pm('cart file ' + id + ' ' + bytes.length + ' ' + pin);
  await sendBlocks(device, 'cart data', bytes);
}

const locked = new Set();
const failedWrite = 'Portable save unconfirmed. Eject and check the cartridge before editing again.';
export function encryptedExport(path) {
  const raw = read(path);
  if (!raw || !raw.subarray(0, 10).equals(Buffer.from('TASCSEC/1\n'))) throw Error('No encrypted cartridge available.');
  return raw;
}

// The caller must explicitly confirm an import. With another cartridge
// code the old volume is opaque. Preserve its ciphertext before replacing it.
export async function importProtected(path, source, key, { requirePreviousKey = false } = {}) {
  const prior = read(path);
  const bytes = Buffer.from(source);
  const clear = await openBytes(bytes, key, 'cartridge');
  let next;
  try { next = await decodeMedium(clear); } finally { clear.fill(0); }
  if (locked.has(path)) throw Error('Eject the cartridge first.');
  if (prior?.equals(bytes)) return;
  if (prior) {
    encryptedExport(path);
    let old;
    try { old = await openBytes(prior, key, 'cartridge'); } catch { /* different cartridge code */ }
    if (!old && requirePreviousKey) throw Error('A guest cannot replace another locked cartridge.');
    if (old) {
      try {
        const original = await decodeMedium(old);
        if (original.id === next.id && next.generation <= original.generation)
          throw Error('Stale or conflicting cartridge generation.');
      } finally { old.fill(0); }
    }
  }
  if (locked.has(path)) throw Error('Eject the cartridge first.');
  publish(path, prior, bytes, true);
}

export async function cartridge(path, key, { existingOnly = false } = {}) {
  const encode = async m => {
    const bytes = await encodeMedium(m);
    if (!key) return Buffer.from(bytes);
    try { return Buffer.from(await sealBytes(bytes, key, 'cartridge')); }
    finally { bytes.fill(0); }
  };
  const decode = async bytes => {
    if (!key) return decodeMedium(bytes);
    const clear = await openBytes(bytes, key, 'cartridge');
    try { return await decodeMedium(clear); }
    finally { clear.fill(0); }
  };
  let medium, raw, owner, options, fault;
  try {
    raw = read(path);
    if (raw === null) {
      if (existingOnly) throw Error('No cartridge');
      const initial = await encode(await factory());
      publish(path, null, initial);
      raw = initial;
    }
    medium = await decode(raw);
  } catch {
    if (key) throw Error('Cannot unlock cartridge. Check the code and saved copy.');
    fault = 'Cannot open cartridge. Original file preserved. Check the file or import a verified copy.';
  }

  function detached() {
    if (locked.has(path)) throw Error('Eject the cartridge first.');
  }
  function ensureCurrent() {
    if (!medium || fault) throw Error(fault ?? 'Cartridge unavailable');
    unchanged(path, raw);
  }
  function release() {
    if (owner) {
      owner.mediaWrite = undefined;
      owner.mediaApps = undefined;
    }
    owner = options = undefined;
    locked.delete(path);
  }
  async function commit(line) {
    try {
      ensureCurrent();
      if (key) {
        const prefix = 'CART WRITE sealed ';
        const hex = line.slice(prefix.length);
        if (options.readOnly || !line.startsWith(prefix) || hex.length % 2 ||
            hex.length > (MAX_MEDIA_BYTES + secureOverhead) * 2 || !/^[0-9a-f]+$/.test(hex))
          throw Error('Expected encrypted media from firmware');
        const bytes = Buffer.from(hex, 'hex');
        const next = await decode(bytes);
        if (next.id !== medium.id || next.generation !== medium.generation + 1)
          throw Error('Unexpected cartridge revision');
        publish(path, raw, bytes);
        medium = next;
        raw = bytes;
        return;
      }
      const parts = /^CART WRITE (note|organizer|calculator|contacts) (-|(?:[0-9a-f]{2}){1,16384})$/.exec(line);
      if (!parts || options.readOnly || !(databaseIds.includes(parts[1])
        ? selectedDatabase(options, parts[1]) : options[parts[1]]))
        throw Error('Invalid cartridge write');
      const data = Buffer.from(parts[2] === '-' ? '' : parts[2], 'hex');
      const value = parts[1] === 'note' ?
        new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data) : data.toString('base64');
      const update = databaseIds.includes(parts[1])
        ? { databases: { ...medium.databases, [parts[1]]: value } } : { [parts[1]]: value };
      const next = { ...medium, ...update, generation: medium.generation + 1 };
      const bytes = await encode(next);
      publish(path, raw, bytes);
      medium = next;
      raw = bytes;
    } catch {
      fault = failedWrite;
      throw Error(failedWrite);
    }
  }

  return {
    status() {
      return {
        id: medium?.id ?? '', generation: medium?.generation ?? 0,
        ...(key ? { protected: true } : {}),
        mounted: !!owner, options: options ? { ...options } : null,
        apps: medium ? [...appIds] : [],
        ...Object.fromEntries(databaseIds.map(id => [id + 'Bytes',
          selectedDatabase(options, id) && medium?.databases?.[id] ?
            Buffer.byteLength(medium.databases[id], 'base64') : 0])),
        files: medium?.files.map(({ name, kind, data }) => ({ name, kind, size: Buffer.byteLength(data, 'base64') })) ?? [],
        ...(fault ? { error: fault } : {}),
      };
    },
    async mount(device, requested, code) {
      validateOptions(requested);
      detached();
      if (!!key !== !!device.protected) throw Error('Cartridge protection mismatch');
      if (device.mediaWrite) throw Error('This device already has a cartridge.');
      ensureCurrent();
      locked.add(path);
      options = { ...requested };
      owner = device;
      try {
        const flags = +options.apps + 2 * options.note + 4 * options.organizer + 8 * options.readOnly +
          (options.database ? 16 : 0) + (options.contacts ? 32 : 0) + (key ? 64 : 0);
        await device.pm('cart begin ' + flags);
        const selected = databaseIds.filter(id => selectedDatabase(options, id));
        if (key) {
          // Simulate the removable disk with its ciphertext. The firmware runs
          // the same FAT, authenticated codec and database path as the board.
          if (!/^[0-9a-f]{64}$/i.test(code)) throw Error('Missing cartridge code');
          await device.pm('cart disk ' + raw.length);
          await sendBlocks(device, 'cart block', raw);
          await device.pm('cart unlock ' + code.toLowerCase());
        } else {
          if (options.apps) for (const id of appIds) await sendFile(device, id, Buffer.from(medium.apps[id], 'base64'), true);
          if (options.note && medium.note) await sendFile(device, 'note', Buffer.from(medium.note));
          if (options.organizer) await sendFile(device, 'organizer', Buffer.from(medium.organizer, 'base64'));
          for (const id of selected) {
            if (medium.databases?.[id]) await sendFile(device, id, Buffer.from(medium.databases[id], 'base64'));
          }
        }
        ensureCurrent();
        await device.pm('cart mount');
        device.mediaWrite = commit;
        device.mediaApps = selected;
      } catch (error) {
        try { if (!device.failed) await device.pm('cart abort'); }
        catch { /* Preserve the original transfer failure if the UART went offline. */ }
        finally { release(); }
        throw error;
      }
    },
    // Called after terminating the attached QEMU process on lock.
    disconnect(device) {
      if (owner && owner === device) release();
      if (key) { medium = undefined; fault = 'Locked'; }
    },
    async eject(device) {
      if (!owner || owner !== device) throw Error('Cartridge not on this device');
      await device.pm('cart eject');
      release();
      if (fault) {
        medium = undefined;
        try {
          raw = read(path);
          medium = await decode(raw);
          fault = undefined;
        } catch { fault = 'Cannot reload cartridge. Check the last confirmed copy.'; }
      }
    },
    database(id) {
      if (key) throw Error('Only encrypted cartridge exports are available.');
      if (!owner || !selectedDatabase(options, id) || !medium.databases?.[id]) throw Error('No mounted app database');
      ensureCurrent();
      return Buffer.from(medium.databases[id], 'base64');
    },
    readFile(index) {
      if (key) throw Error('Only encrypted cartridge exports are available.');
      if (!owner || !Number.isInteger(index) || !medium.files[index]) throw Error('File unavailable');
      ensureCurrent();
      return Buffer.from(medium.files[index].data, 'base64');
    },
    async export() {
      detached();
      ensureCurrent();
      return Buffer.from(raw);
    },
    async import(bytes) {
      detached();
      const source = Buffer.from(bytes);
      const next = await decode(source);
      detached();
      if (raw?.equals(source)) return;
      if (medium?.id === next.id && next.generation <= medium.generation)
        throw Error('Stale or conflicting cartridge generation.');
      try {
        publish(path, raw, source, true);
      } catch {
        throw Error('Could not safely replace cartridge. Check available space and external edits.');
      }
      raw = source;
      medium = next;
      fault = undefined;
    },
  };
}
