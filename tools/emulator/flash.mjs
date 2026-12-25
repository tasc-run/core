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

// ESP-IDF 6.1.1 partition-table.bin hashes. All supported upgrades append
// partitions, leaving the old data and executable offsets unchanged.
const organizerTable = '1e0a9d6a2a81d16cb76a16e0912360ab7e3e0aa7a8d8bf194c8df2adb028d915';
const nvsStart = 0x9000, nvsEnd = 0xf000;
const appsStart = 0x110000;
const upgrades = new Map([
  ['7f00b6c042a89b15b0cac534f82ed988caf29278ff5700b0c511eb1b5bb7c820', { end: appsStart, backup: '.pre-apps' }],
  ['266367bfa0a0a47629d273d2bc91f541a22dd463f73b9466d744bd8831efbca9', { end: 0x220000, backup: '.pre-appdb' }],
  ['8ef5f94d38668854e5baf6424c5409bd8244975ebff5a7da128322f1c315c222', { end: 0x260000, backup: '.pre-appblocks' }],
  ['872dc36e59a70a3572b44c6c4e387603eb2db21e0137a3addb9e0659a62442c3', { end: 0x3e0000, backup: '.pre-organizer' }],
]);

function partitionTable(image) {
  if (image.length !== 0x400000) throw new Error('Incompatible flash size. Expected 4 MiB.');
  return createHash('sha256').update(image.subarray(0x8000, 0x8c00)).digest('hex');
}

// Only a fresh emulator may opt in. Never relabel a legacy device with
// recoverable plaintext, or open a protected device on an older monitor.
const protectedMarker = Buffer.from('TASC-SECURE-1\n');
const markerOffset = 0x220000;
export function prepareFlash({ image }, path, secure = false) {
  if (partitionTable(image) !== organizerTable) throw new Error('Incompatible flash layout in firmware build.');
  const next = Buffer.from(image);
  if (existsSync(path)) {
    const previous = readFileSync(path);
    const marked = previous.subarray(markerOffset, markerOffset + protectedMarker.length).equals(protectedMarker);
    if (secure !== marked) throw Error('Device protection mismatch. Keep the existing flash and use its original profile.');
    const table = partitionTable(previous);
    if (table === organizerTable) {
      previous.copy(next, appsStart, appsStart);
    } else {
      // Upgrades can claim only erased space. The old device must stay intact
      // if the recovery copy cannot be made or its name is already in use.
      const upgrade = upgrades.get(table);
      if (!upgrade || !previous.subarray(upgrade.end).every(byte => byte === 0xff))
        throw new Error('Incompatible flash layout. Back up the device before migration.');
      writeFileSync(path + upgrade.backup, previous, { flag: 'wx', mode: 0o600, flush: true });
      previous.copy(next, appsStart, appsStart, upgrade.end);
    }
    previous.copy(next, nvsStart, nvsStart, nvsEnd);
    if (previous.equals(next)) return;
  } else if (secure) {
    if (!next.subarray(nvsStart, nvsEnd).every(b => b === 0xff) ||
        !next.subarray(appsStart).every(b => b === 0xff)) throw Error('Protected devices require erased user partitions');
    protectedMarker.copy(next, markerOffset);
  }
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, next, { flag: 'wx', mode: 0o600, flush: true });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function qemuCommand(build, path, frozen = process.env.TASC_FROZEN === '1') {
  if (!frozen) return ['idf.py', '-B', build, 'qemu', '--flash-file=' + resolve(path), '--qemu-extra-args=-m 16M -nic none'];
  // ESP-IDF 6.1.1 makes the qemu action depend on the 'all' build target,
  // even with --flash-file. Start the same emulator directly on frozen runs.
  // Match qemu_ext.py's ESP32-S3 rev 0.3 eFuse defaults on disposable media.
  const efuse = resolve(path) + '.efuse';
  if (!existsSync(efuse)) {
    const defaults = Buffer.alloc(1024);
    defaults[38] = 0x0c;
    writeFileSync(efuse, defaults, { flag: 'wx', mode: 0o600 });
  }
  const drive = name => 'file=' + name.replaceAll(',', ',,');
  return ['qemu-system-xtensa', '-M', 'esp32s3', '-m', '16M',
    '-drive', drive(resolve(path)) + ',if=mtd,format=raw',
    '-drive', drive(efuse) + ',if=none,format=raw,id=efuse',
    '-global', 'driver=nvram.esp32s3.efuse,property=drive,value=efuse',
    '-global', 'driver=timer.esp32s3.timg,property=wdt_disable,value=true',
    '-nographic', '-serial', 'mon:stdio', '-nic', 'none'];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = '/data/terminal.bin';
  const layout = await buildImage();
  prepareFlash(layout, path);
  const [command, ...args] = qemuCommand(layout.build, path);
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
