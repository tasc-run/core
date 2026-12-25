// SPDX-License-Identifier: MPL-2.0
type SQLite = {
  memory: WebAssembly.Memory;
  descriptor: WebAssembly.Global;
  rows: WebAssembly.Global;
  image: WebAssembly.Global;
  db_encode_pages(descriptor: number, rows: number, pages: number, image: number): number;
  db_decode_pages(descriptor: number, rows: number, pages: number, image: number, length: number): number;
};

async function binary(): Promise<ArrayBuffer> {
  const url = new URL('./sqlite.wasm', import.meta.url);
  if (url.protocol === 'file:') {
    const files = 'node:fs/promises';
    return Uint8Array.from(await (await import(files)).readFile(url)).buffer;
  }
  const response = await fetch(url);
  if (!response.ok) throw Error('SQLite codec unavailable');
  return response.arrayBuffer();
}

async function load() {
  const { instance } = await WebAssembly.instantiate(await binary());
  const db = instance.exports as unknown as SQLite;
  // The module has a fixed memory size. Reuse its buffers synchronously and
  // always return an independent copy so a second app cannot change a result.
  const schema = new Uint8Array(db.memory.buffer, db.descriptor.value, 164);
  const rows = new Uint8Array(db.memory.buffer, db.rows.value, 4 * 512);
  const image = new Uint8Array(db.memory.buffer, db.image.value, 16384 + 32);

  function prepare(descriptor: Uint8Array) {
    if (descriptor.length !== schema.length) throw Error('Invalid SQLite descriptor');
    const pages = descriptor[3] === 0x33 ? descriptor[6] : 1;
    if (!pages || pages * 512 > rows.length) throw Error('Unsupported SQLite page count');
    schema.set(descriptor);
    image.fill(0);
    rows.fill(0);
    return pages;
  }
  return {
    encode(descriptor: Uint8Array, data: Uint8Array) {
      const pages = prepare(descriptor);
      if (data.length !== pages * 512) throw Error('Invalid SQLite rows');
      rows.set(data);
      const n = db.db_encode_pages(schema.byteOffset, rows.byteOffset, pages, image.byteOffset);
      if (!n || n > 16384) throw Error('Cannot encode SQLite database');
      return image.slice(0, n);
    },
    decode(descriptor: Uint8Array, data: Uint8Array) {
      if (data.length < 512 || data.length > 16384) throw Error('Invalid SQLite image size');
      const pages = prepare(descriptor);
      image.set(data);
      if (!db.db_decode_pages(schema.byteOffset, rows.byteOffset, pages, image.byteOffset, data.length))
        throw Error('Invalid SQLite database');
      return rows.slice(0, pages * 512);
    },
  };
}

let pending: ReturnType<typeof load> | undefined;
export function sqliteCodec() {
  return pending ??= load().catch(error => {
    pending = undefined;
    throw error;
  });
}
