// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { startCore } from './wasm/driver.ts';
import { createFinder, finderLabels } from './finder.ts';

for (const kind of ['rust', 'tinygo'] as const) {
  test(kind + ' virtual phones cannot renew consent or recover a suspended device', async () => {
    const bytes = readFileSync(new URL('wasm/' + kind + '.wasm', import.meta.url));
    const core = await startCore(kind, undefined, Uint8Array.from(bytes).buffer);
    let time = 0;
    const link = createFinder(core, () => time);
    const status = () => finderLabels(link.view())[0];
    link.local(false);
    time += 59999;
    assert.equal(link.peer('request', 2), 'pending');
    assert.deepEqual(finderLabels(link.view()), ['Phone 2 requests pairing', 'Reject', 'Allow']);
    time++;
    assert.equal(link.local(true), 'back');
    assert.equal(status(), 'Off');
    link.local(false);
    link.peer('request', 2);
    link.leave();
    assert.equal(status(), 'Off');
    link.local(false);
    link.peer('request', 1);
    link.local(true);
    link.leave();
    assert.equal(link.peer('ring', 1), 'unavailable');
    assert.equal(link.peer('scan', 1), 'found');
    assert.equal(link.peer('ring', 1), 'ringing');
    time += 12000;
    link.tick();
    assert.equal(status(), 'Found nearby');
    time += 3000;
    assert.equal(link.peer('ring', 1), 'unavailable');
    assert.equal(link.peer('away', 1), 'away');
    time += 29999;
    assert.equal(link.peer('safety', 2), 'unavailable');
    time++;
    assert.equal(link.peer('safety', 2), 'alert');
    assert.equal(link.peer('scan', 2), 'unavailable');
    assert.equal(link.peer('ring', 2), 'ringing');
    link.tick(true);
    assert.equal(link.peer('ring', 2), 'unavailable');
    assert.equal(link.local(false), 'back');
    link.tick(false);
    assert.equal(status(), 'Paused');
    assert.equal(link.peer('scan', 1), 'unavailable');
    link.local(false);
    assert.equal(status(), 'Phone 1 nearby');
    link.local(true);
    assert.equal(status(), 'Off');
    assert.equal(link.peer('scan', 1), 'unavailable');
  });
}
