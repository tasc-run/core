// SPDX-License-Identifier: MPL-2.0
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { checkBundle } from './bundle.mjs';

if (process.argv.length > 3 || (process.argv[2] && process.argv[2] !== '--update')) {
  throw new Error('Usage: node build.mjs [--update]');
}
const cwd = import.meta.dirname;
mkdirSync(new URL('./build/', import.meta.url), { recursive: true });
function run(tool, args) {
  execFileSync(tool, args, { cwd, stdio: 'inherit' });
}

const rustFlags = [];
if (process.env.RUST_SYSROOT) rustFlags.push('--sysroot', process.env.RUST_SYSROOT);
if (process.env.RUST_LLD) rustFlags.push('-C', 'linker=' + process.env.RUST_LLD);
run('rustc', ['--edition', '2021', '--target', 'wasm32-unknown-unknown', '--crate-type', 'cdylib',
  '-C', 'opt-level=s', '-C', 'lto', '-C', 'panic=abort', '-C', 'strip=symbols',
  '-C', 'link-arg=-zstack-size=8192', '-C', 'link-arg=--max-memory=65536',
  ...rustFlags, 'notes.rs', '-o', 'build/rust.wasm']);
run('tinygo', ['build', '-target=wasm-unknown', '-gc=none', '-scheduler=none', '-panic=trap',
  '-opt=z', '-no-debug', '-stack-size=8KB', '-o', 'build/go.wasm', 'notes.go']);
run(process.execPath, ['verify.ts']);
checkBundle(new URL('./build/', import.meta.url), process.argv[2] === '--update');
