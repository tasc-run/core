// SPDX-License-Identifier: MPL-2.0
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fsyncSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const container = import.meta.dirname === '/emulator';
const { appIds, databaseIds, createMedium, validateOptions, decodeMedium, encodeMedium, MAX_MEDIA_BYTES } =
  await import(container ? '/simulator/media.ts' : '../../simulator/media.ts');
export { MAX_MEDIA_BYTES };

// Keep the original Calculator switch compatible with TASCART/2 monitor clients.
export function selectedDatabase(options, id) {
  return databaseIds.includes(id) && !!options?.[id === 'calculator' ? 'database' : id];
}

function read(path) {
  try {
    if (statSync(path).size > MAX_MEDIA_BYTES) throw Error('Oversized cartridge');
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
  for (let offset = 0; offset < bytes.length; offset += 384)
    await device.pm('cart data ' + bytes.subarray(offset, offset + 384).toString('hex'));
}

const locked = new Set();
const failedWrite = 'Portable save unconfirmed. Eject and check the cartridge before editing again.';
export async function cartridge(path) {
  let medium, raw, owner, options, fault;
  try {
    raw = read(path);
    if (raw === null) {
      const initial = Buffer.from(await encodeMedium(await factory()));
      publish(path, null, initial);
      raw = initial;
    }
    medium = await decodeMedium(raw);
  } catch {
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
      const bytes = Buffer.from(await encodeMedium(next));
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
        mounted: !!owner, options: options ? { ...options } : null,
        apps: medium ? [...appIds] : [],
        ...Object.fromEntries(databaseIds.map(id => [id + 'Bytes',
          selectedDatabase(options, id) && medium?.databases?.[id] ?
            Buffer.byteLength(medium.databases[id], 'base64') : 0])),
        files: medium?.files.map(({ name, kind, data }) => ({ name, kind, size: Buffer.byteLength(data, 'base64') })) ?? [],
        ...(fault ? { error: fault } : {}),
      };
    },
    async mount(device, requested) {
      validateOptions(requested);
      detached();
      if (device.mediaWrite) throw Error('This device already has a cartridge.');
      ensureCurrent();
      locked.add(path);
      options = { ...requested };
      owner = device;
      try {
        const flags = +options.apps + 2 * options.note + 4 * options.organizer + 8 * options.readOnly +
          (options.database ? 16 : 0) + (options.contacts ? 32 : 0);
        await device.pm('cart begin ' + flags);
        if (options.apps) for (const id of appIds) await sendFile(device, id, Buffer.from(medium.apps[id], 'base64'), true);
        if (options.note && medium.note) await sendFile(device, 'note', Buffer.from(medium.note));
        if (options.organizer) await sendFile(device, 'organizer', Buffer.from(medium.organizer, 'base64'));
        const selected = databaseIds.filter(id => selectedDatabase(options, id));
        for (const id of selected) {
          if (medium.databases?.[id]) await sendFile(device, id, Buffer.from(medium.databases[id], 'base64'));
        }
        ensureCurrent();
        await device.pm('cart mount');
        device.mediaWrite = commit;
        device.mediaApps = selected;
      } catch (error) {
        try { await device.pm('cart abort'); } finally { release(); }
        throw error;
      }
    },
    async eject(device) {
      if (!owner || owner !== device) throw Error('Cartridge not on this device');
      await device.pm('cart eject');
      release();
      if (fault) {
        medium = undefined;
        try {
          raw = read(path);
          medium = await decodeMedium(raw);
          fault = undefined;
        } catch { fault = 'Cannot reload cartridge. Check the last confirmed copy.'; }
      }
    },
    database(id) {
      if (!owner || !selectedDatabase(options, id) || !medium.databases?.[id]) throw Error('No mounted app database');
      ensureCurrent();
      return Buffer.from(medium.databases[id], 'base64');
    },
    readFile(index) {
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
      const next = await decodeMedium(source);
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
