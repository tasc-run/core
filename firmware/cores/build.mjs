// SPDX-License-Identifier: MPL-2.0
// Invoked by CMake. Never modify a source tree to select a core.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const [, , core, target] = process.argv;
if (!['rust', 'tinygo'].includes(core) || !target) throw new Error('Expected rust or tinygo and an output archive');
const archive = resolve(target);
const cwd = join(import.meta.dirname, core);
const dir = dirname(archive);
mkdirSync(dir, { recursive: true });
function run(tool, ...args) {
  execFileSync(tool, args, { cwd, stdio: 'inherit' });
}

const next = archive + '.tmp';
rmSync(next, { force: true });
if (core === 'rust') {
  const chip = 'xtensa-esp32s3-none-elf';
  run('cargo', 'build', '--locked', '--offline', '-Zbuild-std=core', '--target', chip,
    '--release', '--target-dir', join(dir, 'cargo'));
  copyFileSync(join(dir, 'cargo', chip, 'release/libtasc_core.a'), next);
} else {
  // Retain the C ABI exports and their transitive dependencies only. ESP-IDF
  // owns startup, interrupts, UART, flash, the allocator and the system clock.
  const ir = join(dir, 'core.ll');
  const sections = join(dir, 'sections.o');
  const object = join(dir, 'tinygo.o');
  run('tinygo', 'build', '-target=esp32s3-generic', '-scheduler=none', '-gc=none',
    '-panic=trap', '-opt=z', '-no-debug', '-o', ir, 'core.go');
  run('tinygo', 'clang', '-target', 'xtensa', '-mcpu=esp32s3', '-ffunction-sections',
    '-fdata-sections', '-Oz', '-c', ir, '-o', sections);
  run('xtensa-esp32s3-elf-ld', '-r', '--gc-sections', '-u', 'tasc_identity',
    '-u', 'tasc_step', '-u', 'tasc_enabled', '-u', 'tasc_missing', '-u', 'tasc_power',
    '-u', 'tasc_minute', '-u', 'tasc_stamp', '-u', 'tasc_zone', '-u', 'tasc_agenda', '-o', object, sections);
  run('xtensa-esp32s3-elf-objcopy', '--strip-unneeded', object);
  const imports = execFileSync('xtensa-esp32s3-elf-nm', ['-u', object], { encoding: 'utf8' });
  for (const line of imports.trim().split('\n')) {
    if (line && !/^\s*U (?:memcmp|memcpy|memmove|memset)$/.test(line)) {
      throw new Error('Unsupported TinyGo dependency: ' + line.trim());
    }
  }
  run('xtensa-esp32s3-elf-ar', 'rcs', next, object);
}
renameSync(next, archive);
