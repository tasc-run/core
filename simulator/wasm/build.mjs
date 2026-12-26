// SPDX-License-Identifier: MPL-2.0
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const here = import.meta.dirname;
const source = '../../firmware/cores/';
const rust = source + 'rust/lib.rs';
const tinygo = source + 'tinygo/core.go';
const files = [rust, tinygo, source + 'tinygo/zones.bin', 'build.mjs', 'rust.wasm', 'tinygo.wasm'];
const digest = data => createHash('sha256').update(data).digest('hex');
const read = file => readFileSync(join(here, file));

if (process.argv.length > 3 || (process.argv[2] && process.argv[2] !== '--update')) {
  throw Error('Usage: node simulator/wasm/build.mjs [--update]');
}
const dir = mkdtempSync(join(tmpdir(), 'tasc-core-'));
try {
  const path = name => join(dir, name);
  const run = (tool, args) => execFileSync(tool, args, { cwd: here, stdio: 'inherit' });
  const flags = [];
  if (process.env.RUST_SYSROOT) flags.push('--sysroot', process.env.RUST_SYSROOT);
  if (process.env.RUST_LLD) flags.push('-C', 'linker=' + process.env.RUST_LLD);
  // The firmware panic handler calls ESP-IDF abort(). The browser driver
  // supplies this single import and throws on an unexpected panic.
  writeFileSync(path('imports'), 'abort\n');
  run('rustc', ['--edition', '2021', '--target', 'wasm32-unknown-unknown', '--crate-type', 'cdylib',
    '-C', 'opt-level=s', '-C', 'lto', '-C', 'panic=abort', '-C', 'strip=symbols',
    '-C', 'link-arg=-zstack-size=8192', '-C', 'link-arg=--max-memory=131072',
    '-C', 'link-arg=--allow-undefined-file=' + path('imports'), ...flags, rust, '-o', path('rust.wasm')]);
  run('tinygo', ['build', '-target=wasm-unknown', '-gc=none', '-scheduler=none', '-panic=trap',
    '-opt=z', '-no-debug', '-stack-size=8KB', '-o', path('tinygo.wasm'), tinygo]);

  const outputs = new Map();
  for (const [file, identity] of [['rust.wasm', 1], ['tinygo.wasm', 2]]) {
    const bytes = readFileSync(path(file));
    const { instance } = await WebAssembly.instantiate(bytes, { env: { abort() { throw Error('Core panic'); } } });
    instance.exports._initialize?.();
    if (instance.exports.tasc_identity() !== identity || typeof instance.exports.tasc_step !== 'function') {
      throw Error('Unexpected Core build: ' + file);
    }
    // WebAssembly i32 results arrive in JavaScript as signed numbers.
    const { tasc_enabled, tasc_missing } = instance.exports;
    const enabled = tasc_enabled(0x80000007, 0x8000000b, 0x8000000d) >>> 0;
    if (enabled !== 0x80000001 || (tasc_missing(enabled, 0x80000003) >>> 0) !== 2 ||
        (tasc_missing(0, 0x80000000) >>> 0) !== 0x80000000) {
      throw Error('Unexpected Core capability masks: ' + file);
    }
    for (const name of ['tasc_find', 'tasc_find_route', 'tasc_minute', 'tasc_stamp', 'tasc_zone', 'tasc_agenda']) {
      if (typeof instance.exports[name] !== 'function') throw Error('Missing ' + name + ' in ' + file);
    }
    const { tasc_power } = instance.exports;
    if (tasc_power(0, 10) !== 48 || tasc_power(8, 10) !== 8 || tasc_power(0, 0xffffffff) !== 0) {
      throw Error('Unexpected Core power policy: ' + file);
    }
    outputs.set(file, bytes);
  }
  const manifest = Object.fromEntries(files.map(file => [file, digest(outputs.get(file) ?? read(file))]));
  outputs.set('sha256.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
  for (const [file, bytes] of outputs) {
    if (process.argv[2] === '--update') writeFileSync(join(here, file), bytes);
    else if (!read(file).equals(bytes)) throw Error('Different build output: ' + file);
    console.log(file, bytes.length, 'bytes');
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
