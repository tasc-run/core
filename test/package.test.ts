// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createPackage, parsePackage } from '../firmware/apps/package.ts';

const apps = join(import.meta.dirname, '../firmware/apps');
const manifest = { format: 'tasc.app.v0', id: 'notes-rust', revision: 1, abi: 'tasc.notes.v0',
  permissions: ['notes.read', 'notes.write'] };
const rust = readFileSync(join(apps, 'rust.wasm'));
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest();

test('the v0 layout is canonical, little-endian and covers the header and module', () => {
  const pkg = createPackage(manifest, rust);
  assert.equal(pkg.length, rust.length + 80);
  assert.equal(pkg.subarray(0, 8).toString('hex'), '544153430001030a');
  assert.equal(pkg.readUInt32LE(8), rust.length);
  assert.equal(pkg.readUInt32LE(12), 1);
  assert.equal(pkg.toString('ascii', 16, 26), 'notes-rust');
  assert.deepEqual(pkg.subarray(26, 48), Buffer.alloc(22));
  assert.deepEqual(pkg.subarray(48, -32), rust);
  assert.deepEqual(pkg.subarray(-32), sha256(pkg.subarray(0, -32)));
  assert.deepEqual(parsePackage(pkg).manifest, manifest);
  assert.deepEqual(createPackage({ ...manifest, permissions: [...manifest.permissions].reverse() }, rust), pkg);
  const readonly = { ...manifest, id: 'a'.repeat(32), revision: 0xffffffff, permissions: ['notes.read'] };
  const readPackage = createPackage(readonly, rust);
  assert.equal(readPackage[6], 1);
  assert.deepEqual(parsePackage(readPackage).manifest, readonly);
});

test('reject invalid manifest shapes, versions, IDs, revisions and permissions', () => {
  for (const value of [null, [], {}, { ...manifest, path: 'start' }, { ...manifest, format: 'tasc.app.v1' },
    { ...manifest, abi: 'unknown' }]) assert.throws(() => createPackage(value, rust));
  for (const id of ['', 'a/b', 'a--b', 'a-', '1b', 'A', 'a\n', 'a'.repeat(33), 'è', 5]) {
    assert.throws(() => createPackage({ ...manifest, id }, rust));
  }
  for (const revision of [0, -1, 0x100000000, 1.5, '1']) {
    assert.throws(() => createPackage({ ...manifest, revision }, rust));
  }
  for (const permissions of [null, [], ['notes.write'], ['notes.read', 'notes.read'],
    ['notes.read', 'system'], ['notes.read', 'notes.write', 'notes.write']]) {
    assert.throws(() => createPackage({ ...manifest, permissions }, rust));
  }
});

test('reject noncanonical headers even if their digests match', () => {
  const pkg = createPackage(manifest, rust);
  for (const [offset, byte] of [[0, 0], [4, 1], [5, 0], [6, 0], [6, 2], [6, 5], [7, 0], [7, 33],
    [8, pkg[8] ^ 1], [12, 0], [16, 0xee], [47, 1], [48, 1]]) {
    const changed = Buffer.from(pkg);
    changed[offset] = byte;
    sha256(changed.subarray(0, -32)).copy(changed, changed.length - 32);
    assert.throws(() => parsePackage(changed), 'offset ' + offset);
  }
  for (const offset of [6, 12, 200, pkg.length - 1]) {
    const changed = Buffer.from(pkg);
    changed[offset] ^= 2;
    assert.throws(() => parsePackage(changed), /digest/);
  }
  for (const bytes of [Buffer.alloc(87), pkg.subarray(0, -1), Buffer.concat([pkg, Buffer.alloc(1)]),
    Buffer.alloc(65536 + 81)]) assert.throws(() => parsePackage(bytes));
});

test('validate Wasm bytes, imports and exports without running the module', () => {
  for (const bytes of [Buffer.alloc(7), Buffer.alloc(65537), Buffer.from('0061736d01000000', 'hex'),
    rust.subarray(0, -1)]) assert.throws(() => createPackage(manifest, bytes));
  for (const name of ['tasc', 'note_write', 'buffer', 'memory']) {
    const bytes = Buffer.from(rust);
    const offset = bytes.indexOf(name);
    assert.ok(offset > 0);
    bytes[offset] = 0x78;
    assert.ok(WebAssembly.validate(bytes));
    assert.throws(() => createPackage(manifest, bytes), /Unexpected WebAssembly/);
  }
});

function run(...args: string[]) {
  return spawnSync(process.execPath, args, { encoding: 'utf8' });
}

test('CLI packs and inspects a module, rejects duplicate keys and protects existing output', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tasc-pack-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = join(apps, 'pack.mjs');
  const output = join(dir, 'app.tasc');
  const input = join(dir, 'manifest.json');
  const args = [cli, 'pack', input, join(apps, 'rust.wasm'), output];
  writeFileSync(input, '{"\\u0069d":"other",' + JSON.stringify(manifest).slice(1));
  assert.match(run(...args).stderr, /duplicate/);
  writeFileSync(input, JSON.stringify(manifest));
  assert.equal(run(...args).status, 0);
  assert.match(run(...args).stderr, /EEXIST/);
  const bytes = readFileSync(output);
  assert.deepEqual(JSON.parse(run(cli, 'inspect', output).stdout), {
    manifest, digest: parsePackage(bytes).digest, moduleBytes: rust.length, packageBytes: bytes.length,
  });
});

test('manager examples update the same ID from Rust to Go without changing the factory files', t => {
  const out = mkdtempSync(join(tmpdir(), 'tasc-examples-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const result = run(join(apps, 'pack.mjs'), 'examples', out);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(out).sort(), ['field-notes-v1.tasc', 'field-notes-v2.tasc']);
  for (const [index, guest] of ['rust', 'go'].entries()) {
    const revision = index + 1;
    const sample = parsePackage(readFileSync(join(out, 'field-notes-v' + revision + '.tasc')));
    assert.deepEqual(sample.manifest, { ...manifest, id: 'field-notes', revision });
    assert.deepEqual(sample.wasm, readFileSync(join(apps, guest + '.wasm')));
  }
});

test('bundle verifies both pins before writing, and leaves matching files unchanged', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tasc-bundle-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of ['pack.mjs', 'package.ts', 'trusted.json', 'rust.json', 'rust.wasm', 'go.json', 'go.wasm']) {
    copyFileSync(join(apps, file), join(dir, file));
  }
  const out = join(dir, 'build');
  const args = [join(dir, 'pack.mjs'), 'bundle', out];
  const result = run(...args);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(out).sort(), ['go.tasc', 'rust.tasc', 'trusted.h']);
  const header = readFileSync(join(out, 'trusted.h'), 'utf8');
  for (const app of ['rust', 'go']) {
    const { manifest, digest, wasm } = parsePackage(readFileSync(join(out, app + '.tasc')));
    assert.equal(manifest.id, 'notes-' + app);
    assert.deepEqual(wasm, readFileSync(join(dir, app + '.wasm')));
    assert.ok(header.includes('#define ' + app.toUpperCase() + '_PIN {' + digest.match(/../g)!.map(x => '0x' + x).join(', ') + '}'));
  }
  const times = () => readdirSync(out).sort().map(file => statSync(join(out, file), { bigint: true }).mtimeNs);
  const before = times();
  assert.equal(run(...args).status, 0);
  assert.deepEqual(times(), before);
  const stale = join(out, 'rust.tasc');
  writeFileSync(stale, 'prior build');
  writeFileSync(join(dir, 'go.json'), JSON.stringify({ ...manifest, id: 'notes-go', revision: 2 }));
  assert.match(run(...args).stderr, /Unapproved package/);
  assert.equal(readFileSync(stale, 'utf8'), 'prior build');
});
