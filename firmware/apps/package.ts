// SPDX-License-Identifier: MPL-2.0
import { createHash } from 'node:crypto';

const headerBytes = 48;
const digestBytes = 32;
export const maxModuleBytes = 65536;
export const maxPackageBytes = headerBytes + maxModuleBytes + digestBytes;

type Permission = 'notes.read' | 'notes.write';
export interface AppManifest {
  format: 'tasc.app.v0';
  id: string;
  revision: number;
  abi: 'tasc.notes.v0';
  permissions: Permission[];
}

function checkManifest(value: unknown): asserts value is AppManifest {
  const keys = ['format', 'id', 'revision', 'abi', 'permissions'];
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) {
    throw new Error('Invalid app manifest fields');
  }
  const { format, id, revision, abi, permissions } = value as AppManifest;
  if (format !== 'tasc.app.v0' || abi !== 'tasc.notes.v0') throw new Error('Unsupported app format or ABI');
  if (typeof id !== 'string' || id.length > 32 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id)) {
    throw new Error('Invalid application ID');
  }
  if (!Number.isInteger(revision) || revision < 1 || revision > 0xffffffff) throw new Error('Invalid revision');
  if (!Array.isArray(permissions) || !permissions.includes('notes.read') ||
      permissions.length !== (permissions.includes('notes.write') ? 2 : 1)) {
    throw new Error('Expected notes.read and optionally notes.write, each once');
  }
}

function checkModule(wasm: Buffer<ArrayBuffer>) {
  // Compilation validates bytecode. Never instantiate modules while inspecting packages.
  const module = new WebAssembly.Module(wasm);
  const imports = new Set(['note_read', 'note_write']);
  for (const item of WebAssembly.Module.imports(module)) {
    if (item.kind !== 'function' || item.module !== 'tasc' || !imports.delete(item.name)) {
      throw new Error('Unexpected WebAssembly import');
    }
  }
  if (imports.size) throw new Error('Missing Notes import');
  const required = new Set(['memory', 'buffer', 'load', 'save']);
  // TinyGo also emits floating-point helpers. Firmware never calls these exports.
  const optional = new Set(['_initialize', 'fminimum', 'fminimumf', 'fmaximum', 'fmaximumf']);
  for (const { name, kind } of WebAssembly.Module.exports(module)) {
    if (kind !== (name === 'memory' ? 'memory' : 'function') || (!required.delete(name) && !optional.has(name))) {
      throw new Error('Unexpected WebAssembly export');
    }
  }
  if (required.size) throw new Error('Missing Notes export');
}

function digest(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest();
}

export function createPackage(manifest: unknown, wasm: Uint8Array): Buffer {
  checkManifest(manifest);
  if (wasm.length < 8 || wasm.length > maxModuleBytes) throw new Error('Invalid module size');
  const body = Buffer.alloc(headerBytes + wasm.length);
  body.write('TASC');
  body[4] = 0;
  body[5] = 1;
  body[6] = manifest.permissions.includes('notes.write') ? 3 : 1;
  body[7] = manifest.id.length;
  body.writeUInt32LE(wasm.length, 8);
  body.writeUInt32LE(manifest.revision, 12);
  body.write(manifest.id, 16, 'ascii');
  body.set(wasm, headerBytes);
  checkModule(body.subarray(headerBytes));
  return Buffer.concat([body, digest(body)]);
}

export function parsePackage(input: Uint8Array) {
  if (input.length < headerBytes + 8 + digestBytes || input.length > maxPackageBytes) {
    throw new Error('Invalid package size');
  }
  const bytes = Buffer.from(input);
  const body = bytes.subarray(0, -digestBytes);
  if (!body.subarray(0, 4).equals(Buffer.from('TASC')) || body[4] !== 0 || body[5] !== 1) {
    throw new Error('Unsupported package header');
  }
  const mask = body[6];
  if (mask !== 1 && mask !== 3) throw new Error('Unsupported permission mask');
  const length = body[7];
  if (length < 1 || length > 32 || body.subarray(16 + length, headerBytes).some(byte => byte !== 0)) {
    throw new Error('Invalid application ID length or padding');
  }
  if (body.readUInt32LE(8) !== body.length - headerBytes) throw new Error('Incorrect module length');
  const manifest: AppManifest = {
    format: 'tasc.app.v0',
    id: body.toString('latin1', 16, 16 + length),
    revision: body.readUInt32LE(12),
    abi: 'tasc.notes.v0',
    permissions: mask === 3 ? ['notes.read', 'notes.write'] : ['notes.read'],
  };
  checkManifest(manifest);
  const hash = digest(body);
  if (!hash.equals(bytes.subarray(-digestBytes))) throw new Error('Package digest mismatch');
  const wasm = body.subarray(headerBytes);
  checkModule(wasm);
  return { manifest, wasm, digest: hash.toString('hex') };
}
