// SPDX-License-Identifier: MPL-2.0
import { parseArgs } from 'node:util';
import { readFileSync, statSync } from 'node:fs';
import { maxPackageBytes } from '../firmware/apps/package.ts';
import { build, create } from './build.ts';

const help = `tasc create <name> [--language rust|go]
tasc build [folder] [--language rust|go] [--revision n] [--output file.tasc]
tasc dev [folder] [--language rust|go] [--port 4190]
tasc install <file.tasc> [--port 4178]`;

function integer(value: string, maximum: number) {
  if (!/^[1-9]\d*$/.test(value) || Number(value) > maximum)
    throw Error('Expected an integer in the range 1–' + maximum);
  return Number(value);
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === '--help' || command === 'help') return console.log(help);
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
    language: { type: 'string' }, revision: { type: 'string' },
    output: { type: 'string' }, port: { type: 'string' },
  } });
  const { language, revision, output, port } = values;
  if (language !== undefined && language !== 'rust' && language !== 'go') throw Error(help);
  if (positionals.length > 1 || (command !== 'build' && (revision !== undefined || output !== undefined))
    || (port !== undefined && command !== 'install' && command !== 'dev')) throw Error(help);
  const [path] = positionals;
  if (command === 'create' && path) {
    create(path, language ?? 'rust');
    console.log('Created ' + path + '. Next, cd ' + path + ' and run tasc dev.');
  } else if (command === 'build') {
    build(path ?? '.', { language, revision: revision === undefined ? undefined : integer(revision, 0xffffffff), output });
  } else if (command === 'dev') {
    const { dev } = await import('./dev.ts');
    await dev(path ?? '.', language, integer(port ?? '4190', 65535));
  } else if (command === 'install' && path && language === undefined) {
    const file = statSync(path);
    if (!file.isFile() || file.size > maxPackageBytes) throw Error('Expected a local .tasc package');
    const { install } = await import('./install.ts');
    await install(readFileSync(path), integer(port ?? '4178', 65535));
  } else throw Error(help);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
