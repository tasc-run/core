// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createFindNetwork, nodes, type FindNode } from './find-network.ts';
import { createFinder } from './finder.ts';
import { startCore } from './wasm/driver.ts';

for (const kind of ['rust', 'tinygo'] as const) {
  async function boot() {
    const bytes = readFileSync(new URL('wasm/' + kind + '.wasm', import.meta.url));
    return startCore(kind, undefined, Uint8Array.from(bytes).buffer);
  }
  test(kind + ' opt in locally, revoke on pause or block, no automatic reactivation', async () => {
    const f = createFinder(await boot());
    assert.equal(f.toggleMesh(), false);
    f.local(false);
    f.peer('request', 2);
    assert.equal(f.toggleMesh(), false);
    f.local(true);
    assert.equal(f.toggleMesh(), true);
    assert.equal(f.peer('away', 2), 'away');
    assert.equal(f.toggleMesh(), false);
    assert.equal(f.toggleMesh(), false);
    f.peer('return', 2);
    f.toggleMesh();
    f.local(false);
    assert.equal(f.view().mesh, false);
    f.local(false);
    assert.equal(f.view().mesh, false);
    f.toggleMesh();
    f.tick(true);
    assert.equal(f.view().mesh, false);
    assert.equal(f.toggleMesh(), false);
  });

  test(kind + ' local route, opt-out, lost link, encrypted queue and time bounds', async () => {
    const core = await boot();
    const reached = new Set<FindNode>();
    const network = createFindNetwork((name, flags, age, hops) => {
      reached.add(name);
      return core.findRoute(flags, age, hops);
    });
    assert.equal((await network.run('gps', 'mesh')).result, 'R1 disabled');
    network.setRelay('R1', true);
    assert.equal((await network.run('gps', 'mesh')).result, 'R2 disabled');
    network.setRelay('R2', true);
    assert.equal((await network.run('none', 'mesh')).report, null);
    assert.equal((await network.run('gps', 'gap')).pending, 0);
    const queued = await network.run('witness', 'offline');
    assert.equal(queued.report, null);
    assert.deepEqual(queued.path, ['A', 'B', 'R1', 'R2', 'G']);
    assert.equal(queued.pending, 1);
    assert.ok(!JSON.stringify(queued).includes('latE5'));
    network.advance(899);
    const received = await network.reconnect();
    assert.equal(received.report?.kind, 'witness');
    assert.equal(received.report?.at, 0);
    assert.equal(received.energyMJ, queued.energyMJ);
    assert.equal((await network.reconnect()).delivered, 1);
    assert.equal(network.advance(1).report, null);
    const direct = await network.run('gps', 'mesh');
    assert.deepEqual(direct.path, ['A', 'R1', 'R2', 'E']);
    assert.equal(direct.report?.kind, 'device');
    assert.deepEqual(reached, new Set(nodes));
    for (let i = 1; i <= 8; ++i) assert.equal((await network.run('gps', 'offline')).pending, i);
    assert.equal((await network.run('gps', 'offline')).result, 'Gateway full');
    assert.equal(network.advance(900).expired, 8);
    assert.equal((await network.reconnect()).delivered, 2);
    assert.throws(() => network.advance(-1));
    network.stop();
    assert.equal(network.view().pending, 0);
    await assert.rejects(network.run('gps', 'mesh'));
  });
}
test('revocation cancels in-flight events', async () => {
  const net = createFindNetwork(async () => 1);
  const started = net.run('gps', 'offline');
  net.stop();
  await assert.rejects(started);
  assert.equal(net.view().pending, 0);
  assert.equal(net.view().report, null);
});
