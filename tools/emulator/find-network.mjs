// SPDX-License-Identifier: MPL-2.0
// Eight protected, disposable QEMU profiles per Core. Host-side Link and
// Gateway carry synthetic traffic only. No radio, serial bridge or broker.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUI } from '/simulator/wasm/ui.ts';
import { createFindNetwork, nodes } from '/simulator/find-network.ts';
import { runDevice } from './console.mjs';
import { buildImage, cores } from './flash.mjs';

assert.equal(process.env.TASC_FROZEN, '1');
const layouts = await Promise.all(cores.map(core => buildImage(core)));
assert.deepEqual(layouts.map(l => l.core).sort(), ['rust', 'tinygo']);
const hashes = () => layouts.flatMap(({ build }) =>
  ['qemu_flash.bin', 'tasc.bin', 'tasc.elf'].map(file =>
    createHash('sha256').update(readFileSync(join(build, file))).digest('hex')));
const before = hashes();
const folder = mkdtempSync(join(tmpdir(), 'tasc-find-'));
const ui = await createUI(Uint8Array.from(readFileSync('/simulator/wasm/ui.wasm')).buffer);

async function verify(layout) {
  const endpoints = new Map(), consulted = new Set();
  const network = createFindNetwork((name, flags, age, hops) => {
    consulted.add(name);
    return endpoints.get(name).findRoute(flags, age, hops);
  });
  async function boot(index) {
    if (index === nodes.length) return exercise();
    const name = nodes[index], secret = randomBytes(32);
    try {
      return await runDevice(layout, join(folder, name + '-' + layout.core + '.bin'), async device => {
        endpoints.set(name, device);
        await device.snapshot('finder');
        assert.equal((await device.snapshot('find-mesh')).finder.mesh, false);
        await device.snapshot('find-first');
        await device.snapshot('link-request-1');
        const approved = await device.snapshot('find-second');
        assert.equal(approved.finder.state, 19);
        assert.equal(approved.finder.mesh, false);
        assert.equal(await device.findRoute(2181, 0, 0), 0);
        if (name !== 'C') {
          const enabled = await device.snapshot('find-mesh');
          assert.ok(enabled.finder.mesh);
          assert.ok(Buffer.from(enabled.pixels, 'hex').equals(ui.finder(0, enabled.display.size, 19, false, true)));
        }
        await boot(index + 1);
      }, secret);
    } finally { secret.fill(0); }
  }
  async function exercise() {
    assert.equal((await network.run('gps', 'mesh')).result, 'R1 disabled');
    network.setRelay('R1', true);
    assert.equal((await network.run('gps', 'mesh')).result, 'R2 disabled');
    network.setRelay('R2', true);
    const previous = network.view().energyMJ;
    const direct = await network.run('gps', 'mesh');
    assert.deepEqual(direct.path, ['A', 'R1', 'R2', 'E']);
    assert.equal(direct.report.kind, 'device');
    assert.equal(Math.round((direct.energyMJ - previous) * 10), 2452);
    const queued = await network.run('witness', 'offline');
    assert.equal(queued.pending, 1);
    assert.deepEqual(queued.path, ['A', 'B', 'R1', 'R2', 'G']);
    network.advance(300);
    const restored = await network.reconnect();
    assert.equal(restored.report.kind, 'witness');
    assert.equal(restored.report.at, 0);
    assert.equal(restored.pending, 0);
    assert.equal(restored.energyMJ, queued.energyMJ);
    assert.equal((await network.reconnect()).delivered, 2);
    assert.equal((await network.run('none', 'online')).delivered, 2);
    assert.equal((await network.run('gps', 'gap')).delivered, 2);
    await network.run('gps', 'offline');
    assert.equal(network.advance(900).expired, 1);
    assert.equal((await network.reconnect()).report, null);
    assert.equal((await network.run('gps', 'online')).delivered, 3);
    assert.deepEqual(consulted, new Set(nodes));
    const a = endpoints.get('A');
    assert.equal(await a.findRoute(2049 + 32 + 256, 900, 2), 0);
    assert.equal((await a.snapshot('find-first')).finder.mesh, false);
    assert.equal((await network.run('gps', 'online')).result, 'Discovery unavailable');
    await a.snapshot('find-first');
    assert.equal((await a.snapshot('find-mesh')).finder.mesh, true);
    assert.equal((await a.snapshot('find-second')).finder.mesh, false);
    network.stop();
    console.log('PASS', layout.core, 'five devices, two relays, gateway, encrypted fix, direct witness, interruption, replay, expiry, consent and energy model');
  }
  await boot(0);
}

try {
  for (const layout of layouts) await verify(layout);
  assert.deepEqual(hashes(), before);
  console.log('PASS both frozen images, firmware and ELF unchanged');
} finally { rmSync(folder, { recursive: true, force: true }); }
