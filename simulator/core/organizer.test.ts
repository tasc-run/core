// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { startCore, type CoreKind } from '../wasm/driver.ts';
import { openClock } from './clock.ts';
import { organizer } from './organizer.ts';

const read = (file: string) => Uint8Array.from(readFileSync(new URL(file, import.meta.url))).buffer;
const apps = ['calendar','clock','tasks'].map(id => read('../../examples/' + id + '/dist/' + id + '.tasc'));
const sources = { service: read('../wasm/organizer.wasm'), apps };
const legacy = 'tasc.core.calendar.v1';
const key = 'tasc.core.organizer.v1';
async function boot(kind: CoreKind, values = new Map<string,string>(), binary = sources) {
  const storage = {
    getItem: (id: string) => values.get(id) ?? null,
    setItem(id: string, value: string) { values.set(id, value); },
  };
  const core = await startCore(kind, storage, read('../wasm/' + kind + '.wasm'));
  const clock = openClock(core, storage, () => ({ latitude: 41.9028, longitude: 12.4964 }));
  const app = await organizer(core, storage, clock, () => true, binary);
  app.tick('2028-02-29 12:00', 0);
  return app;
}
for (const kind of ['rust','tinygo'] as const) {
  test(kind + ' imports the old UTC agenda, keeps alarms and protects committed records across removal', async () => {
    const data = Buffer.alloc(512);
    data.write('2028-02-29 12:00');
    data.write('Legacy',16);
    const values = new Map([[legacy, data.toString('base64')]]);
    const app = await boot(kind, values);
    assert.equal(app.count,1);
    assert.equal(app.due,1);
    app.enter('calendar');
    assert.equal(app.page,4);
    assert.doesNotMatch(app.view().labels.join(' '), /Legacy/);
    app.action('open');
    assert.match(app.view().labels.join(' '), /Legacy/);
    assert.ok(app.toggle('calendar'));
    const rebooted = await boot(kind === 'rust' ? 'tinygo' : 'rust',values);
    assert.equal(rebooted.installed('calendar'),false);
    rebooted.enter('calendar');
    assert.equal(rebooted.page,5);
    assert.equal(rebooted.due,1);
    rebooted.enter('notifications');
    rebooted.action('open');
    assert.ok(rebooted.toggle('calendar'));
    const restored = await boot(kind,values);
    assert.equal(restored.count,1);
    assert.equal(restored.due,0);
    assert.equal(values.get(legacy),data.toString('base64'));
    assert.equal(app.toggle('tasks'),false,'a stale client must never replace a newer snapshot');
  });
  test(kind + ' Clock measures elapsed minutes over both DST transitions', async () => {
    for (const [start, end] of [['2028-03-26 00:55','2028-03-26 01:10'],['2028-10-29 00:55','2028-10-29 01:10']]) {
      const app = await boot(kind);
      app.tick(start);
      app.enter('alarms');
      for (const action of ['open','org-right','org-right','cal-type','open']) app.action(action,'15');
      assert.equal(app.count,1);
      assert.equal(app.due,0);
      app.tick(end);
      assert.equal(app.due,1);
    }
  });
  test(kind + ' fails closed on corrupt storage without replacing it', async () => {
    for (const field of [legacy,key]) {
      const values = new Map([[field,'invalid']]);
      const app = await boot(kind,values);
      app.enter('calendar');
      assert.equal(app.page,5);
      assert.equal(app.toggle('clock'),false);
      assert.equal(values.get(field),'invalid');
      if (field === legacy) assert.ok(!values.has(key));
    }
  });
  test(kind + ' isolates broken guest packages and preserves unrelated apps', async () => {
    const invalid = apps[0].slice(0);
    new Uint8Array(invalid)[123] ^= 1;
    const app = await boot(kind, new Map(),{...sources,apps:[invalid,apps[1],apps[2]]});
    app.enter('calendar');
    assert.equal(app.page,5);
    app.enter('tasks');
    app.action('open');
    assert.equal(app.active,'tasks');
    assert.match(app.view().labels.join(' '), /Tasks/);
  });
}
