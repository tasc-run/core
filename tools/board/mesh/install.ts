// SPDX-License-Identifier: MPL-2.0
import { readFileSync } from 'node:fs';
import { stdin, stderr } from 'node:process';
import { pathToFileURL } from 'node:url';
import { parsePackage } from '../../../firmware/apps/package.ts';
import { releases } from '../../../simulator/core/widgets.ts';
import { transport, type App, type Wire } from './bench.ts';
import { port, usbPort } from './serial.ts';

export function examples(read = (id: App) =>
  readFileSync(new URL('../../../examples/' + id + '/dist/' + id + '.tasc', import.meta.url))) {
  return (['trail', 'mesh', 'find-me'] as const).map(id => {
    const bytes = Buffer.from(read(id));
    const { manifest, digest } = parsePackage(bytes);
    if (manifest.id !== id || manifest.revision !== 1 || digest !== releases[id].rust.pin ||
        manifest.abi !== 'tasc.events.v1' || manifest.permissions.join() !== 'data.read')
      throw Error('Unreviewed example');
    return { id, bytes, digest };
  });
}

// Preflight all packages before opening the device. Never upgrade or remove
// existing apps. A rejection stops here and preserves earlier commits.
export async function installExamples(connect: () => Wire & { close(): void },
    report: (id: App) => void = () => {}) {
  const packages = examples();
  const board = connect();
  try {
    const { pm, status } = transport(board);
    for (const { id, bytes, digest } of packages) {
      if (!(await status('home\n')).includes('NO EVENT')) throw Error('Home unavailable');
      if (!await pm('install ' + id + ' ' + bytes.length + ' ' + digest)) throw Error('Install refused');
      for (let at = 0; at < bytes.length; at += 56) {
        if (!await pm('data ' + bytes.subarray(at, at + 56).toString('hex'))) {
          await pm('cancel');
          throw Error('Upload refused');
        }
      }
      if (!await pm('commit')) throw Error('Commit refused');
      report(id);
    }
    await status('home\n');
  } finally { board.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (!stdin.isTTY || !stderr.isTTY || args.length !== 3 || args[0] !== '--install-examples' ||
      args[1] !== '--tasc' || !usbPort(args[2]) || !['darwin', 'linux'].includes(process.platform)) {
    stderr.write('Usage: node tools/board/mesh/install.ts --install-examples --tasc PORT\n');
    process.exitCode = 1;
  } else {
    try {
      await installExamples(() => port(args[2]), id => stderr.write('Installed ' + id + '\n'));
    } catch {
      stderr.write('Stopped. Check local releases, unlocked board and available slots. Earlier installs remain.\n');
      process.exitCode = 1;
    }
  }
}
