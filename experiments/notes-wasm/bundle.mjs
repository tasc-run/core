// SPDX-License-Identifier: MPL-2.0
import { deepStrictEqual } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const bundled = new URL('../../firmware/apps/', import.meta.url);
const manifest = new URL('sha256.json', bundled);
const modules = ['rust.wasm', 'go.wasm'];

export function checkBundle(directory, update = false) {
  const hashes = {};
  for (const file of ['notes.rs', 'notes.go', 'build.mjs', ...modules]) {
    const bytes = readFileSync(new URL(file, modules.includes(file) ? directory : import.meta.url));
    hashes[file] = createHash('sha256').update(bytes).digest('hex');
    if (update && modules.includes(file)) writeFileSync(new URL(file, bundled), bytes);
  }
  if (update) writeFileSync(manifest, JSON.stringify(hashes, null, 2) + '\n');
  deepStrictEqual(hashes, JSON.parse(readFileSync(manifest, 'utf8')), 'Notes source or guest digest mismatch');
  console.log('PASS Notes source, build recipe and Wasm SHA-256 digests');
}

if (import.meta.main) {
  checkBundle(bundled);
  execFileSync(process.execPath, ['verify.ts', '--bundled'], { cwd: import.meta.dirname, stdio: 'inherit' });
}
