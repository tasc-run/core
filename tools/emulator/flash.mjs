// SPDX-License-Identifier: MPL-2.0
// ESP-IDF regenerates qemu_flash.bin by default. Keep it pristine for CI.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const cores = Object.freeze(['rust', 'tinygo']);
export function selectCore(core = process.env.TASC_CORE ?? 'rust') {
  if (!cores.includes(core)) throw new Error('Expected Core rust or tinygo');
  return core;
}

export async function buildImage(core = selectCore(), screen = false) {
  // A frozen session always boots the reviewed images, including on Core switches.
  if (process.env.TASC_FROZEN === '1') {
    const build = join('build', selectCore(core));
    const image = readFileSync(join(build, 'qemu_flash.bin'));
    const firmware = readFileSync(join(build, 'tasc.bin'));
    if (!firmware.length || !image.subarray(0x10000, 0x10000 + firmware.length).equals(firmware))
      throw Error('Frozen image does not match firmware');
    return { core, build, image };
  }
  const build = join(screen ? 'build/screen' : 'build', selectCore(core));
  const compiler = spawn('idf.py', ['-B', build, '-DTASC_CORE=' + core, 'build'], { stdio: 'inherit' });
  const [code] = await once(compiler, 'close');
  if (code !== 0) throw new Error('Failed to build Core ' + core);
  const config = JSON.parse(readFileSync(join(build, 'flasher_args.json')));
  const size = config.flash_settings.flash_size;
  execFileSync('python', ['-m', 'esptool', '--chip=esp32s3', 'merge-bin',
    '--output=qemu_flash.bin', '--pad-to-size=' + size, '@flash_args'],
    { cwd: build, stdio: 'inherit' });

  const image = readFileSync(join(build, 'qemu_flash.bin'));
  return { core, build, image };
}

// ESP-IDF 6.1.1 factory, app-only and current partition-table.bin hashes.
// Any other layout needs its own migration review.
const legacyTable = '7f00b6c042a89b15b0cac534f82ed988caf29278ff5700b0c511eb1b5bb7c820';
const appsTable = '266367bfa0a0a47629d273d2bc91f541a22dd463f73b9466d744bd8831efbca9';
const appdbTable = '8ef5f94d38668854e5baf6424c5409bd8244975ebff5a7da128322f1c315c222';
const nvsStart = 0x9000, nvsEnd = 0xf000;
const appsStart = 0x110000, appsEnd = 0x220000, databasesEnd = 0x260000;

function partitionTable(image) {
  if (image.length !== 0x400000) throw new Error('Incompatible flash size. Expected 4 MiB.');
  return createHash('sha256').update(image.subarray(0x8000, 0x8c00)).digest('hex');
}

export function prepareFlash({ image }, path) {
  if (partitionTable(image) !== appdbTable) throw new Error('Incompatible flash layout in firmware build.');
  const next = Buffer.from(image);
  if (existsSync(path)) {
    const previous = readFileSync(path);
    const table = partitionTable(previous);
    if (table === appdbTable) {
      previous.copy(next, appsStart, appsStart, databasesEnd);
    } else {
      // Upgrades can claim only erased space. The old device must stay intact
      // if the recovery copy cannot be made or its name is already in use.
      const legacy = table === legacyTable;
      const tail = legacy ? appsStart : appsEnd;
      if ((!legacy && table !== appsTable) || !previous.subarray(tail).every(byte => byte === 0xff))
        throw new Error('Incompatible flash layout. Back up the device before migration.');
      writeFileSync(path + (legacy ? '.pre-apps' : '.pre-appdb'), previous, { flag: 'wx', mode: 0o600, flush: true });
      if (!legacy) previous.copy(next, appsStart, appsStart, appsEnd);
    }
    previous.copy(next, nvsStart, nvsStart, nvsEnd);
    if (previous.equals(next)) return;
  }
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, next, { flag: 'wx', mode: 0o600, flush: true });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function qemuArgs(build, path) {
  return ['-B', build, 'qemu', '--flash-file=' + resolve(path), '--qemu-extra-args=-nic none'];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = '/data/terminal.bin';
  const layout = await buildImage();
  prepareFlash(layout, path);
  const result = spawnSync('idf.py', qemuArgs(layout.build, path), { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
