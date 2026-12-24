// SPDX-License-Identifier: MPL-2.0
import { parsePackage } from '../firmware/apps/package.ts';

type Frame = {
  revision: string;
  apps: { id: string; revision: number; events?: boolean }[];
  device: { enabled: string[] };
  event?: { id: string; access: string };
};

export async function install(bytes: Uint8Array, port: number) {
  const { manifest, digest, wasm } = parsePackage(bytes);
  if (manifest.abi !== 'tasc.events.v1' || manifest.format !== 'tasc.app.v1' ||
    !WebAssembly.Module.exports(new WebAssembly.Module(wasm)).some(item => item.name === 'tasc_ui'))
    throw Error('Expected a Tasc UI package');
  const { id, revision } = manifest;
  const origin = 'http://127.0.0.1:' + port;
  async function post<T>(action: string, version?: string, pin?: string): Promise<T> {
    const headers: Record<string, string> = { Origin: origin, 'X-Tasc-Console': '1' };
    if (version) headers['X-Tasc-Revision'] = version;
    if (pin) headers['X-Tasc-Digest'] = pin;
    const response = await fetch(origin + '/input/' + action, {
      method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(30000),
      body: version ? Uint8Array.from(bytes) : undefined,
    });
    if (response.status === 412 || response.status === 409)
      throw Error('Monitor changed or busy. Check its state before retrying.');
    if (!response.ok)
      throw Error(action + ' failed (' + response.status + '): ' + (await response.text()).slice(0, 256));
    return response.json() as Promise<T>;
  }
  const frame = await post<Frame>('frame');
  if (!frame.revision) throw Error('Monitor did not return a revision');
  const current = frame.apps.find(app => app.id === id);
  if (current && (!current.events || !current.revision || current.revision >= revision))
    throw Error('Cannot replace ' + id + ' revision ' + current.revision + '. Use a newer compatible revision.');
  const missing = manifest.requires.filter(feature => !frame.device.enabled.includes(feature));
  if (missing.length) throw Error('Missing device features: ' + missing.join(', '));
  const inspection = await post<{ id: string; revision: number; digest: string; events?: boolean }>('inspect', frame.revision);
  if (!inspection.events || inspection.id !== id || inspection.revision !== revision || inspection.digest !== digest)
    throw Error('Monitor inspection differs from the local package');
  const action = current ? 'update' : 'install';
  const result = await post<Frame>(action, frame.revision, digest);
  if (!result.revision || result.revision === frame.revision || result.event?.id !== id || result.event.access !== 'read' ||
    !result.apps.some(app => app.events && app.id === id && app.revision === revision))
    throw Error('Unconfirmed ' + action + '. Inspect App Manager before retrying.');
  console.log(current ? 'Updated' : 'Installed', id, 'revision', revision, digest, 'on', origin);
}
