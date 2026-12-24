// SPDX-License-Identifier: MPL-2.0
// Test host for the two local examples. No WASI, filesystem or device imports.
import { readFile } from 'node:fs/promises';

const capacity = 512;

export type Language = 'rust' | 'go';
export interface Storage {
  write(bytes: Uint8Array): number;
  read(): Uint8Array | null;
}
interface Notes extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  buffer(): number;
  load(): number;
  save(length: number): number;
}

export async function launch(language: Language, storage: Storage, directory = new URL('./build/', import.meta.url)) {
  if (!['rust', 'go'].includes(language)) throw new Error('Unknown example');
  const bytes = await readFile(new URL(`${language}.wasm`, directory));
  const module = await WebAssembly.compile(bytes);
  let app: Notes;
  function view(ptr: number, len: number) {
    if (!app || ptr < 0 || len < 0 || len > capacity ||
        ptr + len > app.memory.buffer.byteLength) return null;
    return new Uint8Array(app.memory.buffer, ptr, len);
  }
  const instance = await WebAssembly.instantiate(module, {
    tasc: {
      note_write(ptr: number, len: number) {
        const input = view(ptr, len);
        return input ? storage.write(input.slice()) : -1;
      },
      note_read(ptr: number, cap: number) {
        const target = view(ptr, cap);
        if (!target) return -1;
        const data = storage.read();
        if (!data || data.length > cap) return -1;
        target.set(data);
        return data.length;
      },
    },
  });
  app = instance.exports as Notes;
  if (typeof app._initialize === 'function') app._initialize();
  const ptr = app.buffer();
  if (!view(ptr, capacity)) throw new Error('Invalid application buffer');
  return {
    size: bytes.length,
    memory: app.memory.buffer.byteLength,
    save(data: Uint8Array) {
      if (data.length <= capacity) view(ptr, capacity)!.set(data);
      return app.save(data.length);
    },
    load() {
      const len = app.load();
      return view(ptr, len)?.slice() ?? null;
    },
  };
}
