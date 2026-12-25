// SPDX-License-Identifier: MPL-2.0
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createPackage, parsePackage } from '../firmware/apps/package.ts';
import { compileSchema, sqliteBindings } from './sqlite.ts';
import { serviceBindings } from './services.ts';
import { storageBindings } from './storage.ts';
import { bindings, compileUI, type Language } from './tsx.ts';

export type Options = { language?: Language; revision?: number; output?: string };

export function create(name: string, language: Language) {
  if (name.length > 32 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name))
    throw Error('Choose a lowercase application ID of at most 32 characters, e.g. my-counter');
  mkdirSync(name);
  const app = {
    format: 'tasc.app.v1', id: name, revision: 1, abi: 'tasc.events.v1',
    permissions: ['data.read'], requires: ['display', 'storage'], optional: ['keyboard', 'touch'],
  };
  writeFileSync(join(name, 'app.json'), JSON.stringify(app, null, 2) + '\n');
  for (const file of ['ui.tsx', language === 'go' ? 'main.go' : 'main.rs']) {
    writeFileSync(join(name, file), readFileSync(new URL('./starter/' + file, import.meta.url)));
  }
  writeFileSync(join(name, '.gitignore'), '/build/\n');
}

function compile(cwd: string, language: Language) {
  const options = { cwd, stdio: 'inherit' } as const;
  if (language === 'rust') {
    const flags = [];
    if (process.env.RUST_SYSROOT) flags.push('--sysroot', process.env.RUST_SYSROOT);
    if (process.env.RUST_LLD) flags.push('-C', 'linker=' + process.env.RUST_LLD);
    execFileSync('rustc', ['--edition', '2021', '--target', 'wasm32-unknown-unknown', '--crate-type', 'cdylib',
      '-C', 'opt-level=s', '-C', 'lto', '-C', 'panic=abort', '-C', 'strip=symbols',
      '-C', 'link-arg=-zstack-size=8192', '-C', 'link-arg=--max-memory=65536',
      ...flags, 'main.rs', '-o', 'app.wasm'], options);
  } else {
    writeFileSync(join(cwd, 'go.mod'), 'module tasc.local/app\n\ngo 1.24\n');
    execFileSync('tinygo', ['build', '-target=wasm-unknown', '-gc=none', '-scheduler=none', '-panic=trap',
      '-opt=z', '-no-debug', '-stack-size=8KB', '-o', 'app.wasm', '.'], { ...options,
      env: { ...process.env, GOWORK: 'off', GOPROXY: 'off' } });
  }
  return readFileSync(join(cwd, 'app.wasm'));
}

export function build(folder: string, options: Options = {}) {
  const source = (name: string) => readFileSync(join(folder, name), 'utf8');
  const manifest = JSON.parse(source('app.json'));
  if (manifest?.format !== 'tasc.app.v1' || manifest.abi !== 'tasc.events.v1')
    throw Error('Expected a tasc.app.v1 manifest with tasc.events.v1 ABI');
  if (options.revision !== undefined) manifest.revision = options.revision;
  const language = options.language ?? (existsSync(join(folder, 'main.rs')) ? 'rust' : 'go');
  const extension = language === 'go' ? 'go' : 'rs';
  const main = source('main.' + extension);
  const ui = compileUI(source('ui.tsx'));
  const schema = existsSync(join(folder, 'sqlite.json')) ? compileSchema(source('sqlite.json')) : undefined;
  const service = existsSync(join(folder, 'services.json')) ? serviceBindings(JSON.parse(source('services.json')), language) : '';
  if (service && schema) throw Error('Choose either services.json or sqlite.json for this release');
  const secrets = existsSync(join(folder, 'secrets.json')) ? JSON.parse(source('secrets.json')) : undefined;
  if (secrets !== undefined && (schema || service)) throw Error('Secrets require the private data window without SQLite or services');
  const storage = storageBindings(manifest, language, secrets);
  const temp = mkdtempSync(join(tmpdir(), 'tasc-build-'));
  try {
    writeFileSync(join(temp, 'main.' + extension), main);
    writeFileSync(join(temp, 'ui.' + extension), bindings(ui, language) + storage + service + (schema ? sqliteBindings(schema, language) : ''));
    const wasm = compile(temp, language);
    const bytes = createPackage(manifest, wasm);
    const info = parsePackage(bytes);
    const names = new Set(WebAssembly.Module.exports(new WebAssembly.Module(info.wasm)).map(item => item.name));
    if (secrets && !names.has('tasc_data')) throw Error('Missing tasc_data export. Include the generated secret bindings.');
    if (service && !names.has('tasc_services')) throw Error('Missing tasc_services export. Include the generated UI bindings.');
    if (schema && !names.has('tasc_sqlite')) throw Error('Missing tasc_sqlite export. Include the generated UI bindings.');
    if (!names.has('tasc_ui'))
      throw Error('Missing tasc_ui export. Include mod ui; in main.rs.');
    const output = resolve(options.output ?? join(folder, 'build', info.manifest.id + '.tasc'));
    if (!output.endsWith('.tasc')) throw Error('Expected a .tasc output path');
    mkdirSync(dirname(output), { recursive: true });
    const stage = mkdtempSync(join(dirname(output), '.tasc-stage-'));
    try {
      writeFileSync(join(stage, 'package'), bytes);
      renameSync(join(stage, 'package'), output);
    } finally { rmSync(stage, { recursive: true, force: true }); }
    console.log(language, info.manifest.id, 'revision', info.manifest.revision, info.digest, output);
    return { ...info, output, bytes };
  } finally { rmSync(temp, { recursive: true, force: true }); }
}
