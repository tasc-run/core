// SPDX-License-Identifier: MPL-2.0
import { createHash } from 'node:crypto';
import { featureMask, features, namesFor, type Feature } from '../drivers/device.ts';

const v0Header = 48;
const v1Header = 56;
const digestBytes = 32;
export const maxModuleBytes = 65536;
export const maxPackageBytes = v1Header + maxModuleBytes + digestBytes;
const minimum = featureMask(['display', 'storage']);
const known = featureMask(features);

type Permission = 'notes.read' | 'notes.write' | 'data.read' | 'data.write';
interface AppFields {
  id: string;
  revision: number;
  abi: 'tasc.notes.v0' | 'tasc.events.v1';
  permissions: Permission[];
}
export type AppManifest = AppFields & (
  { format: 'tasc.app.v0' } |
  { format: 'tasc.app.v1'; requires: Feature[]; optional: Feature[] }
);

function checkFeatures(required: unknown, optional: unknown) {
  if (!Array.isArray(required) || !Array.isArray(optional) ||
      required.length + optional.length > features.length) throw new Error('Invalid feature lists');
  const all = [...required, ...optional];
  if (new Set(all).size !== all.length || !all.every(name => features.includes(name))) {
    throw new Error('Unknown or duplicate feature');
  }
  if ((featureMask(required) & minimum) !== minimum) throw new Error('Apps require display and storage');
}

function checkManifest(value: unknown): asserts value is AppManifest {
  const keys = ['format', 'id', 'revision', 'abi', 'permissions'];
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid app manifest');
  const manifest = value as AppManifest;
  const { format, id, revision, abi, permissions } = manifest;
  if (format === 'tasc.app.v1') keys.push('requires', 'optional');
  if (Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) {
    throw new Error('Invalid app manifest fields');
  }
  const events = abi === 'tasc.events.v1' && format === 'tasc.app.v1';
  if ((format !== 'tasc.app.v0' && format !== 'tasc.app.v1') || (!events && abi !== 'tasc.notes.v0')) {
    throw new Error('Unsupported app format or ABI');
  }
  if (format === 'tasc.app.v1') checkFeatures(manifest.requires, manifest.optional);
  if (typeof id !== 'string' || id.length > 32 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id)) {
    throw new Error('Invalid application ID');
  }
  if (!Number.isInteger(revision) || revision < 1 || revision > 0xffffffff) throw new Error('Invalid revision');
  const read = events ? 'data.read' : 'notes.read';
  const write = events ? 'data.write' : 'notes.write';
  if (!Array.isArray(permissions) || !permissions.includes(read) ||
      permissions.length !== (permissions.includes(write) ? 2 : 1)) {
    throw new Error('Expected ' + read + ' and optionally ' + write + ', each once');
  }
}

function checkModule(wasm: Buffer<ArrayBuffer>, version: number, abi: number, access: number) {
  // Compilation validates bytecode. Never instantiate modules while inspecting packages.
  const module = new WebAssembly.Module(wasm);
  const imports = new Set<string>(abi === 2 ? [] : ['note_read', 'note_write']);
  if (version === 1) imports.add('feature');
  if (abi === 2 && version === 1) imports.add('query').add('page').add('device');
  let usesDatabase = false;
  for (const item of WebAssembly.Module.imports(module)) {
    if (item.kind !== 'function' || item.module !== 'tasc' || !imports.delete(item.name)) {
      throw new Error('Unexpected WebAssembly import');
    }
    if (item.name === 'query' || item.name === 'page') usesDatabase = true;
  }
  imports.delete('feature');
  imports.delete('query');
  imports.delete('page');
  imports.delete('device');
  if (imports.size) throw new Error('Missing Notes import');
  const required = new Set(abi === 2 ? ['memory', 'tasc_event', 'tasc_view'] : ['memory', 'buffer', 'load', 'save']);
  // TinyGo also emits floating-point helpers. Firmware never calls these exports.
  const optional = new Set(['_initialize', 'fminimum', 'fminimumf', 'fmaximum', 'fmaximumf']);
  if (abi === 2) for (const name of ['tasc_ui', 'tasc_data', 'tasc_clipboard', 'tasc_sqlite']) optional.add(name);
  const exports = WebAssembly.Module.exports(module);
  const services = ['tasc_services', 'tasc_step_service', 'tasc_service_kind'];
  if (abi === 2 && exports.some(item => services.includes(item.name))) {
    if (access !== 3 || usesDatabase || exports.some(item => ['tasc_sqlite', 'tasc_data', 'tasc_clipboard'].includes(item.name))) {
      throw Error('Service apps require data.read and data.write, without private data windows');
    }
    for (const name of services) required.add(name);
    required.add('tasc_ui');
  }
  if (usesDatabase) required.add('tasc_sqlite');
  if (exports.some(item => item.name === 'tasc_sqlite')) {
    required.add('tasc_data');
    required.add('tasc_ui');
  }
  for (const { name, kind } of exports) {
    if (kind !== (name === 'memory' ? 'memory' : 'function') || (!required.delete(name) && !optional.has(name))) {
      throw new Error('Unexpected WebAssembly export');
    }
  }
  if (required.size) throw new Error('Missing WebAssembly export: ' + [...required].join(', '));
}

function digest(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest();
}

export function createPackage(manifest: unknown, wasm: Uint8Array): Buffer {
  checkManifest(manifest);
  if (wasm.length < 8 || wasm.length > maxModuleBytes) throw new Error('Invalid module size');
  const headerBytes = manifest.format === 'tasc.app.v1' ? v1Header : v0Header;
  const body = Buffer.alloc(headerBytes + wasm.length);
  body.write('TASC');
  if (manifest.format === 'tasc.app.v1') {
    body[4] = 1;
    body.writeUInt32LE(featureMask(manifest.requires), 48);
    body.writeUInt32LE(featureMask(manifest.optional), 52);
  }
  body[5] = manifest.abi === 'tasc.events.v1' ? 2 : 1;
  body[6] = manifest.permissions.length === 2 ? 3 : 1;
  body[7] = manifest.id.length;
  body.writeUInt32LE(wasm.length, 8);
  body.writeUInt32LE(manifest.revision, 12);
  body.write(manifest.id, 16, 'ascii');
  body.set(wasm, headerBytes);
  checkModule(body.subarray(headerBytes), body[4], body[5], body[6]);
  return Buffer.concat([body, digest(body)]);
}

export function parsePackage(input: Uint8Array) {
  if (input.length < v0Header + 8 + digestBytes || input.length > maxPackageBytes) {
    throw new Error('Invalid package size');
  }
  const bytes = Buffer.from(input);
  const body = bytes.subarray(0, -digestBytes);
  const events = body[5] === 2 && body[4] === 1;
  if (!body.subarray(0, 4).equals(Buffer.from('TASC')) || body[4] > 1 || (body[5] !== 1 && !events)) {
    throw new Error('Unsupported package header');
  }
  const headerBytes = body[4] === 1 ? v1Header : v0Header;
  const mask = body[6];
  if (mask !== 1 && mask !== 3) throw new Error('Unsupported permission mask');
  const length = body[7];
  if (length < 1 || length > 32 || body.subarray(16 + length, v0Header).some(byte => byte !== 0)) {
    throw new Error('Invalid application ID length or padding');
  }
  const size = body.readUInt32LE(8);
  if (size < 8 || size > maxModuleBytes || size !== body.length - headerBytes) throw new Error('Incorrect module length');
  const required = body[4] === 1 ? body.readUInt32LE(48) : minimum;
  const optional = body[4] === 1 ? body.readUInt32LE(52) : 0;
  if ((required | optional) & ~known) throw new Error('Unknown feature bits');
  const fields: AppFields = {
    id: body.toString('latin1', 16, 16 + length),
    revision: body.readUInt32LE(12),
    abi: events ? 'tasc.events.v1' : 'tasc.notes.v0',
    permissions: events
      ? mask === 3 ? ['data.read', 'data.write'] : ['data.read']
      : mask === 3 ? ['notes.read', 'notes.write'] : ['notes.read'],
  };
  const manifest: AppManifest = body[4] === 1
    ? { ...fields, format: 'tasc.app.v1', requires: namesFor(required), optional: namesFor(optional) }
    : { ...fields, format: 'tasc.app.v0' };
  checkManifest(manifest);
  const hash = digest(body);
  if (!hash.equals(bytes.subarray(-digestBytes))) throw new Error('Package digest mismatch');
  const wasm = body.subarray(headerBytes);
  checkModule(wasm, body[4], body[5], body[6]);
  return { manifest, required, optional, wasm, digest: hash.toString('hex') };
}
