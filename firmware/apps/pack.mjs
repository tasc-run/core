// SPDX-License-Identifier: MPL-2.0
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPackage, maxModuleBytes, maxPackageBytes, parsePackage } from './package.ts';

function read(path, limit) {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > limit) throw new Error('Invalid file type or size');
  return readFileSync(path);
}

function json(path) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(read(path, 4096));
  const value = JSON.parse(text);
  // Both JSON inputs are flat. Reject shadowed keys even when JSON.parse
  // would keep only the last occurrence, including escaped key spellings.
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      text.match(/"(?:[^"\\]|\\.)*"\s*:/g)?.length !== Object.keys(value).length) {
    throw new Error('Invalid or duplicate JSON keys');
  }
  return value;
}

function pack(manifest, wasm) {
  return createPackage(json(manifest), read(wasm, maxModuleBytes));
}

function update(path, bytes) {
  if (statSync(path, { throwIfNoEntry: false })?.size === bytes.length && readFileSync(path).equals(bytes)) return;
  const temp = path + '.' + randomUUID();
  writeFileSync(temp, bytes, { flag: 'wx' });
  try { renameSync(temp, path); } finally { rmSync(temp, { force: true }); }
}

function bundle(directory, examples = false) {
  const trusted = json(join(import.meta.dirname, 'trusted.json'));
  if (Object.keys(trusted).length !== 2) throw new Error('Expected two trusted packages');
  const files = new Map();
  let header = '#pragma once\n';
  for (const app of ['rust', 'go']) {
    const input = join(import.meta.dirname, app);
    const bytes = pack(input + '.json', input + '.wasm');
    const { manifest, digest, wasm } = parsePackage(bytes);
    if (manifest.id !== 'notes-' + app || trusted[manifest.id] !== digest) {
      throw new Error('Unapproved package for ' + app);
    }
    if (examples) {
      const revision = app === 'rust' ? 1 : 2;
      files.set('field-notes-v' + revision + '.tasc', createPackage({ ...manifest, id: 'field-notes', revision }, wasm));
      continue;
    }
    const pin = digest.match(/../g).map(pair => '0x' + pair).join(', ');
    header += '#define ' + app.toUpperCase() + '_PIN {' + pin + '}\n';
    files.set(app + '.tasc', bytes);
  }
  if (!examples) files.set('trusted.h', Buffer.from(header));
  mkdirSync(directory, { recursive: true });
  for (const [file, bytes] of files) update(join(directory, file), bytes);
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'pack' && args.length === 3) {
    writeFileSync(args[2], pack(args[0], args[1]), { flag: 'wx' });
  } else if (command === 'inspect' && args.length === 1) {
    const bytes = read(args[0], maxPackageBytes);
    const { manifest, digest, wasm } = parsePackage(bytes);
    console.log(JSON.stringify({ manifest, digest, moduleBytes: wasm.length, packageBytes: bytes.length }, null, 2));
  } else if (['bundle', 'examples'].includes(command) && args.length === 1) {
    bundle(args[0], command === 'examples');
  } else {
    throw new Error('Usage: node pack.mjs pack MANIFEST MODULE OUTPUT | inspect FILE | bundle DIRECTORY | examples DIRECTORY');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
