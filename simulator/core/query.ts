// SPDX-License-Identifier: MPL-2.0
// Browser hosts mirror the firmware's ordered SQL2/SQL3 selection over the current
// private window. The host chooses the backing store before the guest starts.
type Guest = { memory: WebAssembly.Memory; tasc_sqlite(): number; tasc_data(): number };
type Column = { at: number; type: number };
type Table = { start: number; count: number; width: number; columns: Column[] };

function parse(descriptor: Uint8Array) {
  const fail = (): never => { throw Error('Invalid SQLite schema'); };
  const version = descriptor[4], count = descriptor[5];
  const magic = String.fromCharCode(...descriptor.subarray(0, 4));
  const pages = magic === 'SQL3' ? descriptor[6] : 1;
  if (descriptor.length !== 164 || !count || count > 4 || descriptor[7] ||
      (magic === 'SQL3' ? pages < 2 || pages > 64 : magic !== 'SQL2' || descriptor[6])) fail();
  let cursor = 8, start = 0, last = 0;
  const tables: Table[] = [];
  function name(seen: Set<string>) {
    const end = descriptor.indexOf(0, cursor);
    if (end < 0 || end - cursor > 15) fail();
    const id = String.fromCharCode(...descriptor.subarray(cursor, end));
    if (!/^[a-z][a-z0-9_]*$/.test(id) || id.startsWith('sqlite_') || seen.has(id)) fail();
    seen.add(id);
    cursor = end + 1;
  }
  const names = new Set<string>();
  for (let i = 0; i < count; i++) {
    const since = descriptor[cursor++], rows = descriptor[cursor++], size = descriptor[cursor++];
    if (!since || since < last || since > last + 1 || !rows || rows > 64 || !size || size > 8) fail();
    last = since;
    name(names);
    const columns: Column[] = [], fields = new Set(['position']);
    let width = 0;
    for (let j = 0; j < size; j++) {
      const type = descriptor[cursor++];
      if (!type || type > 3) fail();
      name(fields);
      columns.push({ at: width, type });
      width += [0, 1, 4, 8][type];
    }
    tables.push({ start, count: rows, width, columns });
    start += rows * width;
  }
  if (version !== last || start > 512 || descriptor.subarray(cursor).some(Boolean)) fail();
  return { tables, used: start, pages, descriptor, end: cursor };
}

function layout(guest: Guest) {
  const descriptor = new Uint8Array(guest.memory.buffer, guest.tasc_sqlite(), 164).slice();
  return { ...parse(descriptor), address: guest.tasc_data(), memory: guest.memory };
}

type Schema = ReturnType<typeof layout>;
type Store = Pick<Storage, 'getItem' | 'setItem'>;
export type RowDatabase = {
  owner: 'calculator' | 'contacts';
  readOnly: boolean;
  check(): void;
  read(descriptor: Uint8Array): Uint8Array;
  write(rows: Uint8Array): void;
};

// Older browser releases saved only the first 512 bytes, without a descriptor.
// From SQL3 on we persist the schema and every window together in one record.
function restore(bytes: Uint8Array, schema: Schema | undefined, rows: Uint8Array) {
  if (bytes.length === 512) {
    if (schema && bytes.subarray(schema.used).some(Boolean)) throw Error('Invalid private rows');
    rows.set(bytes);
    return;
  }
  if (!schema || schema.pages === 1) throw Error('Cannot downgrade paged data');
  const old = parse(bytes.subarray(0, 164));
  const { descriptor, pages } = schema;
  if (old.pages !== pages || bytes.length !== 164 + pages * 512 || old.end > schema.end ||
      old.descriptor.subarray(8, old.end).some((b, i) => b !== descriptor[8 + i]) ||
      (old.end !== schema.end && descriptor[old.end] <= old.descriptor[4]))
    throw Error('Incompatible paged schema');
  for (let i = 0; i < pages; i++) {
    const start = 164 + 512 * i;
    if (bytes.subarray(start + old.used, start + 512).some(Boolean)) throw Error('Invalid private rows');
  }
  rows.set(bytes.subarray(164));
}

function openRows(guest: Partial<Guest>, writable: boolean, key: string, storage?: Store, database?: RowDatabase) {
  if (database && (storage || !guest.tasc_data || !guest.memory || !writable)) throw Error('Invalid database binding');
  if (!guest.tasc_data || !guest.memory) return;
  const descriptor = guest.tasc_sqlite && new Uint8Array(guest.memory.buffer, guest.tasc_sqlite(), 164).slice();
  const address = guest.tasc_data(), memory = guest.memory;
  const schema = descriptor && String.fromCharCode(...descriptor.subarray(0, 4)) !== 'SQL1'
    ? { ...parse(descriptor), address, memory } : undefined;
  const view = new Uint8Array(memory.buffer, address, 512);
  const pages = schema?.pages ?? 1;
  const header = pages > 1 ? 164 : 0;
  const record = new Uint8Array(header + pages * 512);
  if (header && schema) record.set(schema.descriptor);
  let index = 0, saved: string | null = null, migrate = false;
  let persistent = database ? !database.readOnly : !!storage && writable;
  if (storage) {
    try { saved = storage.getItem(key); }
    catch { persistent = false; }
  }
  if (database) {
    if (!schema) throw Error('Expected a SQLite schema');
    const rows = database.read(schema.descriptor);
    if (rows.length !== pages * 512) throw Error('Invalid SQLite window count');
    for (let i = 0; i < pages; i++) {
      if (rows.subarray(i * 512 + schema.used, (i + 1) * 512).some(Boolean)) throw Error('Invalid private rows');
    }
    record.set(rows, header);
    view.set(windowAt(0));
  } else if (saved !== null) {
    let paged = pages > 1;
    try {
      const bytes = Uint8Array.from(atob(saved), c => c.charCodeAt(0));
      paged ||= bytes.length > 512;
      restore(bytes, schema, record.subarray(header));
      migrate = pages > 1 && (bytes.length === 512 || record.subarray(0, header).some((b, i) => bytes[i] !== b));
      view.set(windowAt(0));
    } catch (error) {
      // Older single-window builds remain usable in memory if their data is
      // corrupt. Never open a paged record with an incompatible guest.
      if (paged) throw error;
      persistent = false;
    }
  } else if (pages > 1) view.fill(0);
  else windowAt(0).set(view);

  function windowAt(page: number) {
    const start = header + page * 512;
    return record.subarray(start, start + 512);
  }
  function dirty() {
    const current = windowAt(index);
    return view.some((v, i) => v !== current[i]);
  }
  return {
    schema,
    get persistent() { return persistent; },
    get index() { return index; },
    change(next: number) {
      if (!Number.isInteger(next) || next < 0 || next >= pages || dirty()) return -1;
      view.set(windowAt(next));
      index = next;
      return index;
    },
    checkpoint() {
      if (!writable || (storage && !persistent) || (!migrate && !dirty())) return;
      const current = windowAt(index);
      if (schema && view.subarray(schema.used).some(Boolean)) {
        if (database) view.set(current);
        throw Error('Invalid private rows');
      }
      if (database) {
        // A read-only calculation can still return a result. A failed save must
        // never appear in the next history query or fall back to local storage.
        try {
          if (!database.readOnly) {
            const next = record.slice(header);
            next.set(view, index * 512);
            database.write(next);
            current.set(view);
          }
        } finally { view.set(current); }
        return;
      }
      // The SDK preview keeps checkpoints in memory. In the simulator a failed
      // or conflicting write leaves this window dirty until the app restarts.
      if (storage) {
        try {
          if (storage.getItem(key) !== saved) throw Error('History changed in another tab');
          const next = record.slice();
          next.set(view, current.byteOffset);
          const encoded = btoa(String.fromCharCode(...next));
          storage.setItem(key, encoded);
          saved = encoded;
        } catch { persistent = false; return; }
      }
      current.set(view);
      migrate = false;
    },
  };
}

// As in firmware, host work is bounded separately from Wasm execution.
export function eventQueries(exports: () => unknown) {
  let select = queryHost(exports);
  let remaining = 0, changes = 0;
  let rows: ReturnType<typeof openRows>;
  function beginEvent() { remaining = 8; changes = 4; }
  return {
    beginEvent,
    open(writable: boolean, key = '', storage?: Store, database?: RowDatabase) {
      rows = openRows(exports() as Partial<Guest>, writable, key, storage, database);
      select = queryHost(exports, rows?.schema);
    },
    get persistent() { return rows?.persistent ?? false; },
    run<T>(event: () => T, checkpoint = true) {
      beginEvent();
      try {
        const result = event();
        if (checkpoint) rows?.checkpoint();
        return result;
      } finally { changes = remaining = 0; }
    },
    page(next: number) {
      if (!rows?.schema || rows.schema.pages === 1) return -1;
      if (next === -1 || next === rows.index) return rows.index;
      if (!changes) return -1;
      const result = rows.change(next);
      if (result !== -1) changes--;
      return result;
    },
    query(...args: Parameters<typeof select>) {
      if (!remaining) return -1;
      remaining--;
      return select(...args);
    },
  };
}

type WidgetGuest = {
  tasc_event(event: number, value: number, state: number): number;
  tasc_view(state: number, field: number): number;
};

// The event and both view fields share one host budget. Never checkpoint an
// invalid frame or spend more guest calls when the browser redraws it.
export function widgetEvents(guest: WidgetGuest, queries: ReturnType<typeof eventQueries>,
                             read: (offset: number, limit: number) => string) {
  let state = 0;
  return (event: number, value = 0) => {
    const frame = queries.run(() => {
      const next = guest.tasc_event(event, value, state);
      const field = (index: number, limit: number) => read(guest.tasc_view(next, index) >>> 0, limit);
      return { next, view: { value: field(3, 16), caption: field(4, 20) } };
    }, event !== 0);
    state = frame.next;
    return frame.view;
  };
}

export function queryHost(exports: () => unknown, schema?: Schema) {
  return (tableIndex: number, columnIndex: number, op: number, value: bigint, offset: number): number => {
    try {
      schema ??= layout(exports() as Guest);
      const table = schema.tables[tableIndex];
      if (!table || offset < 0 || op < 0 || op > 5) return -1;
      const column = columnIndex === 255 ? { at: 0, type: 0 } : table.columns[columnIndex];
      if (!column || typeof value !== 'bigint') return -1;
      const { at, type } = column;
      if ((type === 1 && BigInt.asUintN(8, value) !== value) ||
          ((type === 0 || type === 2) && BigInt.asIntN(32, value) !== value)) return -1;
      const view = new DataView(schema.memory.buffer, schema.address, 512);
      for (let k = schema.used; k < 512; k++) if (view.getUint8(k)) return -1;
      for (let i = 0; i < table.count; ++i) {
        const base = table.start + i * table.width;
        let present = false;
        for (let k = 0; k < table.width; ++k) if (view.getUint8(base + k)) { present = true; break; }
        if (!present) continue;
        const field = type === 0 ? BigInt(i) : type === 1 ? BigInt(view.getUint8(base + at)) :
          type === 2 ? BigInt(view.getInt32(base + at, true)) : view.getBigInt64(base + at, true);
        const matches = [field === value, field !== value, field < value, field <= value, field > value, field >= value];
        if (matches[op] && offset-- === 0) return i + 1;
      }
      return 0;
    } catch { return -1; }
  };
}
