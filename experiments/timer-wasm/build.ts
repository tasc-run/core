// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createPackage, parsePackage } from '../../firmware/apps/package.ts';
import { apps, releases, sourceHashes, verifyTimers } from './verify.ts';

if (process.argv.length > 3 || (process.argv[2] && process.argv[2] !== '--update')) {
  throw Error('Usage: node build.ts [--update]');
}
const cwd = import.meta.dirname;
const build = new URL('./build/', import.meta.url);
mkdirSync(build, { recursive: true });

const rustFlags = [];
if (process.env.RUST_SYSROOT) rustFlags.push('--sysroot', process.env.RUST_SYSROOT);
if (process.env.RUST_LLD) rustFlags.push('-C', 'linker=' + process.env.RUST_LLD);
execFileSync('rustc', ['--edition', '2021', '--target', 'wasm32-unknown-unknown', '--crate-type', 'cdylib',
  '-C', 'opt-level=s', '-C', 'lto', '-C', 'panic=abort', '-C', 'strip=symbols',
  '-C', 'link-arg=-zstack-size=8192', '-C', 'link-arg=--max-memory=65536',
  ...rustFlags, 'timer.rs', '-o', 'build/timer.wasm'], { cwd, stdio: 'inherit' });
execFileSync('tinygo', ['build', '-target=wasm-unknown', '-gc=none', '-scheduler=none', '-panic=trap',
  '-opt=z', '-no-debug', '-stack-size=8KB', '-o', 'build/timer-go.wasm', 'timer.go'], { cwd, stdio: 'inherit' });

const packages = releases.map(name => {
  const wasm = readFileSync(new URL(name + '.wasm', build));
  const manifest = JSON.parse(readFileSync(new URL(name + '.json', apps), 'utf8'));
  const bytes = createPackage(manifest, wasm);
  const { digest } = parsePackage(bytes);
  return { name, bytes, digest };
});
verifyTimers(packages.map(item => item.bytes));
const pins = new URL('sha256.json', import.meta.url);
const hashes = {
  sources: sourceHashes(),
  packages: Object.fromEntries(packages.map(({ name, digest }) => [name, digest])),
};
if (process.argv[2] === '--update') {
  for (const { name, bytes } of packages) writeFileSync(new URL(name + '.tasc', apps), bytes);
  writeFileSync(pins, JSON.stringify(hashes, null, 2) + '\n');
}
assert.deepEqual(hashes, JSON.parse(readFileSync(pins, 'utf8')));
for (const { name, bytes, digest } of packages) {
  assert.ok(bytes.equals(readFileSync(new URL(name + '.tasc', apps))), 'Rebuilt package differs from ' + name + '.tasc');
  console.log(name, bytes.length, digest);
}
