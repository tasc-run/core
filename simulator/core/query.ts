// SPDX-License-Identifier: MPL-2.0
// Browser hosts mirror the firmware's ordered SQL2 selection over the current
// private window. They never open a database or read another origin's rows.
type Guest = { memory: WebAssembly.Memory; tasc_sqlite(): number; tasc_data(): number };
type Column = { at: number; type: number };
type Table = { start: number; count: number; width: number; columns: Column[] };

function layout(guest: Guest) {
  const descriptor = new Uint8Array(guest.memory.buffer, guest.tasc_sqlite(), 164);
  const fail = (): never => { throw Error('Invalid SQL2 schema'); };
  const version = descriptor[4], count = descriptor[5];
  if (String.fromCharCode(...descriptor.subarray(0, 4)) !== 'SQL2' ||
      !count || count > 4 || descriptor[6] || descriptor[7]) fail();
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
  return { tables, used: start, address: guest.tasc_data(), memory: guest.memory };
}

// As in firmware, host work is bounded separately from Wasm execution.
export function eventQueries(exports: () => unknown) {
  const select = queryHost(exports);
  let remaining = 0;
  return {
    beginEvent() { remaining = 8; },
    query(...args: Parameters<typeof select>) {
      if (!remaining) return -1;
      remaining--;
      return select(...args);
    },
  };
}

export function queryHost(exports: () => unknown) {
  let schema: ReturnType<typeof layout> | undefined;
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
