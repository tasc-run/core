// SPDX-License-Identifier: MPL-2.0
// ESP-IDF regenerates qemu_flash.bin by default. Keep it pristine for CI.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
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
  const build = join(screen ? 'build/screen' : 'build', selectCore(core));
  const compiler = spawn('idf.py', ['-B', build, '-DTASC_CORE=' + core, 'build'], { stdio: 'inherit' });
  const [code] = await once(compiler, 'close');
  if (code !== 0) throw new Error('Failed to build Core ' + core);
  const config = JSON.parse(readFileSync(join(build, 'flasher_args.json')));
  const size = config.flash_settings.flash_size;
  execFileSync('python', ['-m', 'esptool', '--chip=esp32s3', 'merge-bin',
    '--output=qemu_flash.bin', '--pad-to-size=' + size, '@flash_args'],
    { cwd: build, stdio: 'inherit' });

  // Get the current device layout from ESP-IDF's own partition parser.
  const table = config['partition-table'];
  const file = join(build, table.file);
  const csv = execFileSync('python', [
    join(process.env.IDF_PATH, 'components/partition_table/gen_esp32part.py'), file,
  ], { encoding: 'utf8' });
  const nvs = csv.match(/^nvs,data,nvs,(0x[\da-f]+|\d+),(0x[\da-f]+|\d+)([KM]?),/im);
  if (!nvs) throw new Error('Expected an NVS data partition');
  const start = Number(nvs[1]);
  const end = start + Number(nvs[2]) * ({ K: 1024, M: 1048576 }[nvs[3]] ?? 1);
  const image = readFileSync(join(build, 'qemu_flash.bin'));
  if (!start || end <= start || end > image.length) throw new Error('Invalid NVS bounds');
  return { core, build, image, tableOffset: Number(table.offset), table: readFileSync(file), start, end };
}

export function prepareFlash({ image, tableOffset, table, start, end }, path) {
  const next = Buffer.from(image);
  if (existsSync(path)) {
    const previous = readFileSync(path);
    if (previous.length !== image.length ||
        !previous.subarray(tableOffset, tableOffset + table.length).equals(table)) {
      throw new Error('Incompatible flash layout. Back up the device before migration.');
    }
    previous.copy(next, start, start, end);
    if (previous.equals(next)) return;
  }
  const temp = path + '.' + process.pid + '.tmp';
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
