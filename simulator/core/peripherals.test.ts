// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { openWidgets } from './widgets.ts';
import { virtualDevices } from './peripherals.ts';
import { featureMask } from '../../firmware/drivers/device.ts';

function rig() {
  let slot = 'A', tick = 0, enabled = featureMask(['display', 'storage', 'gnss', 'lora']);
  const io = virtualDevices(() => slot, () => tick);
  async function load(name: string) {
    const bytes = readFileSync(new URL('../../examples/' + name.replace(/-go$/, '') + '/dist/' + name + '.tasc', import.meta.url));
    return openWidgets(Uint8Array.from(bytes).buffer, bytes.subarray(-32).toString('hex'), () => enabled, undefined, io);
  }
  return { io, load, peer() { slot = 'B'; }, expire() { tick += 30000; },
    deny() { enabled &= ~featureMask(['gnss']); } };
}
const rome = { latitude: 41.9028, longitude: 12.4964 };

test('a single reviewed virtual SOS crosses devices, without crossing protocols', async () => {
  for (const [network, service] of [['M', 2], ['C', 3]] as const) {
    const { io, load, peer } = rig();
    const app = await load('find-me');
    assert.equal(app.view().value, 'GPS off');
    io.setActive(true);
    io.sample(rome);
    app.press(network);
    assert.equal(app.press('S').value, 'Arm first');
    assert.deepEqual(app.press('K'), {caption:'TEST SOS? 41.902800', value:'12.496400'});
    app.press('X');
    assert.equal(app.press('S').value, 'Arm first');
    app.press('K');
    io.sample({...rome, longitude: 12.5});
    assert.equal(app.press('S').value, 'Fix changed');
    assert.equal(io.pending(service), false);
    io.sample(rome);
    app.press('K');
    assert.equal(app.press('S').value, 'Queued');
    assert.equal(app.press('S').value, 'Arm first');
    assert.equal(io.finish(service, 'A'), false);
    assert.equal(io.finish(service, 'B'), true);
    assert.equal(io.finish(service, 'B'), false);
    assert.equal(app.press('R').value, 'Virtual peer');
    peer();
    const inbox = await load('mesh-go');
    assert.equal(inbox.press(network === 'M' ? 'C' : 'M').value, 'No messages');
    const first = inbox.press(network);
    const second = inbox.press('R');
    assert.equal(first.value + second.value, 'TEST SOS 41.902800 12.496400');
    io.setActive(false);
    assert.equal(io.pending(service), false);
  }
});

test('loss, expiry, blocked sensors and non-finite fixes cannot queue a message', async () => {
  const { io, load, expire, deny } = rig();
  io.setActive(true);
  const app = await load('find-me');
  for (const [latitude, longitude] of [[-90,-180],[90,180],[0,0]]) {
    io.sample({latitude, longitude});
    assert.equal(app.press('K').caption, 'TEST SOS? ' + latitude.toFixed(6));
    io.sample(null);
    assert.equal(app.press('S').value, 'No fix');
  }
  io.sample({latitude:NaN, longitude:0});
  assert.equal(app.press('K').value, 'No fix');
  io.sample(rome);
  app.press('K');
  expire();
  assert.equal(app.press('S').value, 'Fix expired');
  io.sample(rome);
  app.press('K');
  deny();
  assert.equal(app.press('S').value, 'GPS blocked');
  assert.equal(io.pending(2), false);
});

test('GPS loss or movement withdraws a queued SOS before routing and ordinary text has its own status', async () => {
  const { io, load } = rig();
  io.setActive(true);
  const app = await load('find-me');
  for (const change of [null, {...rome, latitude: 0}]) {
    io.sample(rome);
    app.press('K');
    assert.equal(app.press('S').value, 'Queued');
    io.sample(change);
    assert.equal(io.finish(2, 'B'), false);
    assert.equal(app.press('R').value, 'Failed');
  }
  const mesh = await load('mesh');
  mesh.press('N');
  mesh.paste('Dinner');
  mesh.press('K');
  mesh.press('S');
  assert.equal(io.finish(2, 'B'), true);
  assert.equal(app.press('R').value, 'No TX status');
});

test('guest device imports require declared features and discard failed events', () => {
  const { io, expire } = rig();
  io.setActive(true);
  io.sample(rome);
  assert.equal(io.call(0, -1, 1, 1, 0), -2147483648);
  assert.equal(io.call(0, -1, 2, 0, 0), 4);
  assert.equal(io.call(-1, 0, 2, 32, 65), 0);
  assert.equal(io.call(-1, -1, 2, 32, 65), 0);
  for (const ok of [false, true]) {
    io.begin(true);
    assert.equal(io.call(-1, -1, 2, 32, 65), 1);
    assert.equal(io.call(-1, -1, 3, 32, 66), 0);
    assert.equal(io.call(-1, -1, 2, 33, 2), -1);
    assert.equal(io.call(-1, -1, 2, 33, 1), 1);
    assert.equal(io.call(-1, -1, 2, 33, 1), 0);
    io.end(ok);
    assert.equal(io.pending(2), ok);
  }
  expire();
  assert.equal(io.finish(2,'B'),false);
  assert.equal(io.call(-1,-1,2,18,0),4);
});
