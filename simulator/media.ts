// SPDX-License-Identifier: MPL-2.0
// The same removable image is consumed by the browser and the local UART driver.
// Executable trust comes from this release, never from a checksum on imported media.
export type AppId = 'calendar' | 'clock' | 'tasks';
export const databaseIds = ['calculator', 'contacts'] as const;
export type DatabaseId = typeof databaseIds[number];
export type MediaFile = { name: string; kind: 'photo' | 'map' | 'database'; data: string };
export type Medium = {
  id: string; generation: number; apps: Record<AppId, string>;
  note: string; organizer: string; files: MediaFile[];
  databases?: Partial<Record<DatabaseId, string>>;
};
export type MountOptions = {
  apps: boolean; note: boolean; organizer: boolean; database?: boolean; contacts?: boolean; readOnly: boolean;
};
export const MAX_MEDIA_BYTES = 3 * 1024 * 1024;
export const MAX_FILE_BYTES = 1536 * 1024;
export const appIds = ['calendar', 'clock', 'tasks'] as const;
const hashes = [
  '7a0d9261e7622b1c3e57f53792124f1ed75e54a682c1ed05d849404ec232ef89',
  'f471dd1daa2dae5529e537bebc76f4f7369db66947641a5e97a836fc3fde794d',
  '71e779293705421c2f4deb0c39ec17cfbda055bf8b2949de9761d1127a8006df',
];
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const headers = ['TASCART/1\n', 'TASCART/2\n', 'TASCART/3\n'];
function headerFor(m: Medium) {
  if (m.databases?.contacts) return headers[2];
  return m.databases ? headers[1] : headers[0];
}

// Pin the owner and layout here. A cartridge cannot supply SQL or pick its own schema.
// Checked against the SDK compiler and both reviewed packages in the media tests.
export function calculatorSchema() {
  const descriptor = new Uint8Array(164);
  descriptor.set(encoder.encode('SQL2\x02\x02\0\0\x01\x0a\x04history\0\x01operator\0\x03lhs\0\x03rhs\0\x03result\0' +
    '\x02\x01\x01stats\0\x02completed\0'));
  return descriptor;
}
export function contactsSchema() {
  const descriptor = new Uint8Array(164);
  descriptor.set(encoder.encode('SQL3\x01\x01\x04\0\x01\x10\x04people\0\x03n0\0\x03n1\0\x03p0\0\x03p1\0'));
  return descriptor;
}

// Each SDK window holds 16 pairs of fixed-width ASCII fields. Empty positions
// remain zero-filled so edits and deletions never renumber another page.
export function validateContacts(rows: Uint8Array) {
  if (rows.length !== 4 * 512) throw Error('Invalid Contacts window count');
  const field = (bytes: Uint8Array) => {
    const end = bytes.indexOf(0);
    if (end < 0) return String.fromCharCode(...bytes);
    if (bytes.subarray(end).some(Boolean)) throw Error('Invalid Contacts padding');
    return String.fromCharCode(...bytes.subarray(0, end));
  };
  for (let i = 0; i < rows.length; i += 32) {
    if (!rows.subarray(i, i + 32).some(Boolean)) continue;
    const name = field(rows.subarray(i, i + 16)), phone = field(rows.subarray(i + 16, i + 32));
    if (!/^[\x20-\x7e]+$/.test(name) || name.trim() !== name || name === '_' || !/^\+?[0-9]+$/.test(phone))
      throw Error('Invalid contact record');
  }
}

export function to64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}
export function from64(value: string) {
  if (typeof value !== 'string' || value.length > MAX_MEDIA_BYTES) throw Error('Invalid binary field');
  const raw = atob(value);
  if (btoa(raw) !== value) throw Error('Invalid base64');
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function fields(value: unknown, names: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== names.length || names.some(k => !Object.hasOwn(value, k)))
    throw Error('Unexpected cartridge fields');
}

export function validateOptions(value: unknown): asserts value is MountOptions {
  const keys = ['apps', 'note', 'organizer', 'readOnly'];
  for (const key of ['database', 'contacts']) if (value && Object.hasOwn(value, key)) keys.push(key);
  fields(value, keys);
  const o = value as MountOptions;
  if (Object.values(o).some(v => typeof v !== 'boolean') || !(o.apps || o.note || o.organizer || o.database || o.contacts))
    throw Error('Select cartridge apps or a portable collection');
}

// Same 32 × 96-byte wire records as firmware/main/organizer_record.h. No device
// preferences, permissions, NVS handles or SQLite journal can cross this boundary.
function checkAgenda(bytes: Uint8Array) {
  if (bytes.length !== 3072) throw Error('Invalid agenda length');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  for (let i = 0; i < bytes.length; i += 96) {
    const row = bytes.subarray(i, i + 96);
    if (!row.some(Boolean)) continue;
    const time = view.getUint32(i, true), kind = row[4];
    const title = row.subarray(8, 88), end = title.indexOf(0);
    const text = decoder.decode(title.subarray(0, end));
    if (kind < 1 || kind > 4 || ![0,10,60,255].includes(row[5]) || row[6] > 3 || row[7] > 3 ||
        (time === 0 ? kind !== 3 || row[5] !== 255 || row[7] !== 0 : time < 15778080 || time >= 68374080) ||
        end < 1 || title.subarray(end).some(Boolean) || !/[^ ]/.test(text) || /[\u0000-\u001f\u007f-\u009f]/.test(text))
      throw Error('Invalid agenda record');
  }
}

export function validateMedium(value: unknown): asserts value is Medium {
  const keys = ['id', 'generation', 'apps', 'note', 'organizer', 'files'];
  if (value && Object.hasOwn(value, 'databases')) keys.push('databases');
  fields(value, keys);
  const m = value as Medium;
  if (Object.hasOwn(m, 'databases')) {
    const db = m.databases;
    if (!db || !Object.keys(db).length) throw Error('Missing private database');
    fields(db, databaseIds.filter(id => Object.hasOwn(db, id)));
    for (const value of Object.values(db)) {
      const bytes = from64(value);
      if (bytes.length < 1024 || bytes.length > 16384 || bytes.length % 1024 ||
          decoder.decode(bytes.subarray(0, 16)) !== 'SQLite format 3\0')
        throw Error('Invalid private database');
    }
  }
  if (typeof m.id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(m.id) ||
      !Number.isSafeInteger(m.generation) || m.generation < 0 || !Array.isArray(m.files) || m.files.length > 32)
    throw Error('Invalid cartridge catalog');
  fields(m.apps, appIds);
  for (const id of appIds) {
    const bytes = from64(m.apps[id]);
    if (bytes.length < 96 || bytes.length > 65624) throw Error('Invalid package size');
  }
  if (typeof m.note !== 'string' || !m.note.isWellFormed() || encoder.encode(m.note).length > 512 ||
      /[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(m.note)) throw Error('Invalid portable note');
  checkAgenda(from64(m.organizer));
  const names = new Set<string>();
  for (const file of m.files) {
    fields(file, ['name','kind','data']);
    if (typeof file.name !== 'string' || !file.name.isWellFormed() || !file.name.trim() ||
        file.name === '.' || file.name === '..' || encoder.encode(file.name).length > 128 ||
        /[\\/\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(file.name) ||
        !['photo', 'map', 'database'].includes(file.kind)) throw Error('Invalid file entry');
    const key = file.name.normalize('NFC').toLowerCase();
    if (names.has(key)) throw Error('Duplicate file name');
    names.add(key);
    const bytes = from64(file.data);
    if (!bytes.length || bytes.length > MAX_FILE_BYTES) throw Error('Invalid file size');
    if (file.kind === 'database' && (bytes.length < 512 || bytes.length % 512 ||
        decoder.decode(bytes.subarray(0,16)) !== 'SQLite format 3\0')) throw Error('Expected a standalone SQLite file');
  }
  if (encoder.encode(JSON.stringify(m)).length + headerFor(m).length + 65 > MAX_MEDIA_BYTES) throw Error('Cartridge full');
}

async function digest(bytes: Uint8Array<ArrayBuffer>) {
  const result = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(result), b => b.toString(16).padStart(2, '0')).join('');
}
async function checkApps(m: Medium) {
  if (m.databases) {
    const { sqliteCodec } = await import('./wasm/sqlite.ts');
    const sqlite = await sqliteCodec();
    for (const id of databaseIds) {
      const data = m.databases[id];
      if (!data) continue;
      const schema = id === 'calculator' ? calculatorSchema() : contactsSchema();
      const rows = sqlite.decode(schema, from64(data));
      if (id === 'contacts') validateContacts(rows);
      if (to64(sqlite.encode(schema, rows)) !== data) throw Error('Unexpected private database content');
    }
  }
  for (const [index, id] of appIds.entries()) {
    if (await digest(from64(m.apps[id])) !== hashes[index]) throw Error('Unrecognized cartridge package: ' + id);
  }
}
export async function createMedium(apps: ArrayBuffer[]): Promise<Medium> {
  if (apps.length !== appIds.length) throw Error('Expected three Organizer packages');
  const [calendar, clock, tasks] = apps.map(b => to64(new Uint8Array(b)));
  const m = { id: crypto.randomUUID(), generation: 0, apps: { calendar, clock, tasks },
    note: '', organizer: to64(new Uint8Array(3072)), files: [] };
  validateMedium(m);
  await checkApps(m);
  return m;
}

export async function encodeMedium(m: Medium) {
  // Snapshot before hashing so concurrent edits cannot change the approved bytes.
  const snapshot = structuredClone(m);
  validateMedium(snapshot);
  const body = JSON.stringify(snapshot);
  await checkApps(snapshot);
  return encoder.encode(headerFor(snapshot) + await digest(encoder.encode(body)) + '\n' + body);
}
export async function decodeMedium(bytes: Uint8Array): Promise<Medium> {
  if (bytes.length > MAX_MEDIA_BYTES) throw Error('Cartridge too large');
  const text = decoder.decode(bytes);
  const header = headers.find(value => text.startsWith(value));
  if (!header || text[header.length + 64] !== '\n') throw Error('Unsupported cartridge');
  const body = text.slice(header.length + 65);
  if (await digest(encoder.encode(body)) !== text.slice(header.length, header.length + 64))
    throw Error('Cartridge integrity check failed');
  const m: unknown = JSON.parse(body);
  if (JSON.stringify(m) !== body) throw Error('Non-canonical cartridge');
  validateMedium(m);
  if (header !== headerFor(m)) throw Error('Cartridge version does not match contents');
  await checkApps(m);
  return m;
}
