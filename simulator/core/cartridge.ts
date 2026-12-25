// SPDX-License-Identifier: MPL-2.0
import { calculatorSchema, from64, to64, validateMedium, validateOptions, type MediaFile, type Medium, type MountOptions } from '../media.ts';
import type { RowDatabase } from './query.ts';

export type Device = 'A' | 'B';
export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export const mediaKey = 'tasc.virtual.cartridge.v1';
const noteKey = 'tasc.core.note.v1';

// Keep imported objects inert. Catalog labels are not trusted file types.
const extensions = {
  photo: /\.(?:png|jpe?g|webp|gif|heic|avif)$/i,
  map: /\.(?:map|mbtiles|pmtiles|geojson|osm|pbf|gpx)$/i,
  database: /\.(?:db|sqlite|sqlite3)$/i,
};
export function downloadName(file: MediaFile) {
  const name = file.name.replace(/[\p{Cf}<>:"|?*]/gu, '_').replace(/^[.\s-]+/, '');
  return name && extensions[file.kind].test(name) ? name : (name || file.kind) + '.bin';
}

// The original device keeps its storage keys, including the legacy agenda.
// New devices have their own installs, permissions, clocks and private app data.
export function deviceStore(storage: Store, device: Device): Store {
  if (device === 'A') return storage;
  const prefix = 'tasc.device.' + device + '.';
  return {
    getItem: key => storage.getItem(prefix + key),
    setItem: (key, value) => storage.setItem(prefix + key, value),
    removeItem: key => storage.removeItem(prefix + key),
  };
}

export function replaceMedium(storage: Store, expected: string | null, medium: Medium) {
  validateMedium(medium);
  const next = JSON.stringify(medium);
  if (storage.getItem(mediaKey) !== expected) throw Error('Cartridge changed. Eject and insert it again.');
  storage.setItem(mediaKey, next);
  if (storage.getItem(mediaKey) !== next) throw Error('Cartridge write not confirmed.');
  return next;
}

// The panel holds an exclusive browser lock for the lifetime of this mount.
// Writes use one localStorage item and compare the entire prior generation.
export function mount(storage: Store, snapshot: string, options: MountOptions, changed = () => {}) {
  validateOptions(options);
  let medium: Medium = JSON.parse(snapshot);
  validateMedium(medium);
  let live = true;
  function check() {
    if (!live || storage.getItem(mediaKey) !== snapshot) throw Error('Cartridge unavailable. Eject and insert it again.');
  }
  check();
  const grants = new Uint8Array(104);
  function save(update: Partial<Pick<Medium, 'note' | 'organizer' | 'files' | 'databases'>>) {
    check();
    if (options.readOnly) throw Error('Read-only cartridge.');
    const next = { ...medium, ...update, generation: medium.generation + 1 };
    snapshot = replaceMedium(storage, snapshot, next);
    medium = next;
    changed();
  }
  return {
    options, grants, check,
    get medium() { check(); return medium; },
    get apps() {
      check();
      return options.apps ? [medium.apps.calendar, medium.apps.clock, medium.apps.tasks]
        .map(data => Uint8Array.from(from64(data)).buffer) : undefined;
    },
    get records() { check(); return from64(medium.organizer); },
    saveRecords(records: Uint8Array) { save({ organizer: to64(records) }); },
    saveFiles(files: Medium['files']) { save({ files }); },
    async calculatorDatabase(): Promise<RowDatabase> {
      if (!options.database) throw Error('Calculator history was not selected.');
      const { sqliteCodec } = await import('../wasm/sqlite.ts');
      const codec = await sqliteCodec();
      const schema = calculatorSchema();
      check();
      let image = medium.databases?.calculator;
      function current() {
        check();
        if (image !== medium.databases?.calculator) throw Error('Reopen Calculator to load the latest history.');
      }
      return {
        readOnly: options.readOnly,
        check: current,
        read(descriptor) {
          current();
          if (descriptor.length !== schema.length || descriptor.some((b, i) => b !== schema[i]))
            throw Error('Incompatible Calculator schema.');
          return image ? codec.decode(schema, from64(image)) : new Uint8Array(512);
        },
        write(rows) {
          current();
          const next = to64(codec.encode(schema, rows));
          save({ databases: { calculator: next } });
          image = next;
        },
      };
    },
    notes(local: Store) {
      if (!options.note) return local;
      return {
        getItem(key: string) { check(); return key === noteKey ? medium.note : local.getItem(key); },
        setItem(key: string, value: string) {
          check();
          if (key === noteKey) save({ note: value });
          else local.setItem(key, value);
        },
      };
    },
    eject() { live = false; grants.fill(0); },
  };
}

export type Cartridge = ReturnType<typeof mount>;
