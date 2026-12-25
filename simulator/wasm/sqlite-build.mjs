// SPDX-License-Identifier: MPL-2.0
// From Core, build in the same pinned image as QEMU. Omit --update to verify.
// docker run --rm --entrypoint node -v "$PWD:/src" -w /src \
//   tasc-local/firmware:dual-idf-6.1.1-sqlite-3.55.0 simulator/wasm/sqlite-build.mjs --update
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const here = import.meta.dirname;
const firmware = '../../firmware/main/';
const sources = ['sqlite-build.mjs', 'sqlite.c', ...['app_db.c', 'app_db.h', 'app_pager.h', 'sqlite_build.c'].map(file => firmware + file)];
const digest = data => createHash('sha256').update(data).digest('hex');
const update = process.argv[2] === '--update';
if (process.argv.length !== (update ? 3 : 2)) throw Error('Usage: node sqlite-build.mjs [--update]');
const dir = mkdtempSync(join(tmpdir(), 'tasc-sqlite-wasm-'));
const run = (tool, args) => execFileSync(tool, args, { cwd: dir, stdio: 'inherit' });
function verify(path, expected) {
  if (digest(readFileSync(path)) !== expected) throw Error('Unexpected contents of ' + path);
}

// Build-only WebAssembly sysroot. No installation or WASI services at runtime.
function sysroot(name, path, sha) {
  const pkg = join(dir, name + '.deb');
  run('curl', ['-fsSL', '--retry', '3', 'https://deb.debian.org/debian/pool/main/' + path, '-o', pkg]);
  verify(pkg, sha);
  run('dpkg-deb', ['-x', pkg, dir]);
  return readFileSync(join(dir, 'usr/share/doc', name, 'copyright'));
}

// Carry the sysroot notices with the distributed binary.
function size(value) {
  return value < 128 ? [value] : [(value & 127) | 128, ...size(value >>> 7)];
}
function withNotices(module, notices) {
  const name = Buffer.from('tasc.notices');
  const content = Buffer.concat([Buffer.from(size(name.length)), name, ...notices]);
  return Buffer.concat([module, Buffer.from([0, ...size(content.length)]), content]);
}

try {
  verify('/opt/sqlite/sqlite3.c', 'd16663a4682aed21b2e595c68d94758b94c1efba655636093cf18f12b4c1df5a');
  verify('/opt/sqlite/sqlite3.h', '40f64c4288bb9ec835d5f8926bfcbb610e715af625d4041a4d82beaaa3945ed6');
  const notices = [
    sysroot('wasi-libc', 'w/wasi-libc/wasi-libc_0.0~git20241209.574b88d-2_all.deb',
      'b7716260051d289248b7667f81fa2792c125d888ff51da3fa09c6272cc0bd11d'),
    sysroot('libclang-rt-22-dev-wasm32', 'l/llvm-toolchain-22/libclang-rt-22-dev-wasm32_22.1.8-1~deb13u5_all.deb',
      '2bc1bedb19c55ab185cf915a428ac157bed523ad1ce24c3f91fa888f4db29ffd'),
  ];
  const compile = (input, output) => run('tinygo', ['clang', '--target=wasm32-wasip1', '-Oz',
    '-isystem', '/opt/tinygo/lib/clang/include', '-isystem', 'usr/include/wasm32-wasi',
    '-I/opt/sqlite', '-I' + join(here, firmware), '-ffunction-sections', '-fdata-sections',
    '-c', join(here, input), '-o', output]);
  compile(firmware + 'sqlite_build.c', 'sqlite.o');
  compile('sqlite.c', 'codec.o');
  const linker = join(execFileSync('rustc', ['--print', 'target-libdir'], { encoding: 'utf8' }).trim(),
    '../bin/gcc-ld/wasm-ld');
  run(linker, ['--no-entry', '--export=db_encode_pages', '--export=db_decode_pages', '--export=descriptor',
    '--export=rows', '--export=image', '--strip-all', '--gc-sections', '--stack-first', '-z', 'stack-size=131072',
    '--initial-memory=1048576', '--max-memory=1048576', '-o', 'sqlite.wasm', 'sqlite.o', 'codec.o',
    'usr/lib/wasm32-wasi/libc.a', 'usr/lib/llvm-22/lib/clang/22/lib/wasi/libclang_rt.builtins-wasm32.a']);
  const bytes = withNotices(readFileSync(join(dir, 'sqlite.wasm')), notices);
  const module = new WebAssembly.Module(bytes);
  if (WebAssembly.Module.imports(module).length) throw Error('SQLite codec must have no host imports');
  const hashes = Object.fromEntries(sources.map(file => [file, digest(readFileSync(join(here, file)))]));
  hashes['sqlite.wasm'] = digest(bytes);
  const manifest = Buffer.from(JSON.stringify(hashes, null, 2) + '\n');
  for (const [file, contents] of [['sqlite.wasm', bytes], ['sqlite-sha256.json', manifest]]) {
    const path = join(here, file);
    if (update) writeFileSync(path, contents);
    else verify(path, digest(contents));
  }
  console.log(update ? 'Built' : 'Verified', 'SQLite Wasm', bytes.length, hashes['sqlite.wasm']);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
