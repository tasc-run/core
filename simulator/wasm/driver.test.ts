// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import { startCore } from './driver.ts';
import { adapters, board, features, featureMask } from '../../firmware/drivers/device.ts';
import { capabilities, coreNotes, storageReady } from '../profile.ts';

const read = (file: string) => readFileSync(new URL(file, import.meta.url));

function serve(t: TestContext) {
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    assert.ok(['rust.wasm', 'tinygo.wasm'].some(file => url.href === new URL(file, import.meta.url).href));
    return new Response(readFileSync(url));
  });
}

function store() {
  const values = new Map<string, string>();
  return {
    values,
    getItem(key: string) { return values.get(key) ?? null; },
    setItem(key: string, value: string) { values.set(key, value); },
  };
}

test('the browser binaries track both firmware sources and the compiler recipe', () => {
  const hashes = JSON.parse(read('sha256.json').toString());
  const files = ['../../firmware/cores/rust/lib.rs', '../../firmware/cores/tinygo/core.go',
    '../../firmware/cores/tinygo/zones.bin',
    'build.mjs', 'rust.wasm', 'tinygo.wasm'];
  assert.deepEqual(Object.keys(hashes), files);
  for (const file of files) assert.equal(createHash('sha256').update(read(file)).digest('hex'), hashes[file], file);
  for (const kind of ['rust', 'tinygo']) {
    const module = new WebAssembly.Module(read(kind + '.wasm'));
    assert.deepEqual(WebAssembly.Module.imports(module),
      kind === 'rust' ? [{ module: 'env', name: 'abort', kind: 'function' }] : []);
  }
});

test('the browser and bundled Notes guests agree on the device contract', () => {
  assert.deepEqual(features, ['display', 'keyboard', 'touch', 'storage', 'clock', 'timer',
    'wifi', 'bluetooth', 'gnss', 'lora', 'imu', 'battery',
    'epaper', 'monochrome', 'grayscale', 'color', 'partial-refresh', 'buttons', 'trackball', 'storage.protected']);
  for (const app of ['rust', 'go']) {
    const { requires, optional } = JSON.parse(read('../../firmware/apps/' + app + '.json').toString());
    assert.deepEqual(coreNotes, { requires, optional });
  }
});

test('a storage object alone does not establish availability', () => {
  const data = store();
  data.setItem('tasc.core.note.v1', 'Keep');
  const storage = { ...data, removeItem: (key: string) => data.values.delete(key) };
  assert.ok(storageReady(storage));
  assert.deepEqual([...data.values], [['tasc.core.note.v1', 'Keep']]);
  function denied(): never { throw Error('Denied'); }
  assert.equal(storageReady({ ...storage, getItem: denied }), false);
  assert.equal(storageReady({ ...storage, setItem: denied }), false);
  assert.equal(storageReady({ ...storage, setItem() {} }), false);
  const profile = capabilities(false);
  assert.equal(profile.app('Notes').compatible, true);
  assert.equal(profile.app('Notes').has('storage'), false);
  assert.equal(profile.app('Timer').has('timer'), true);
  assert.equal(profile.app('Clock').has('clock'), true);
});

for (const kind of ['rust', 'tinygo'] as const) {
  test(kind + ' resolves battery thresholds, charging and user restrictions', async t => {
    serve(t);
    const core = await startCore(kind);
    for (let flags = 0; flags < 16; flags++) {
      for (const percent of [0, 5, 10, 11, 100, 0xffffffff]) {
        const saving = !!(flags & 5) || (percent <= 10 && !(flags & 8));
        const blocked = saving || !!(flags & 2);
        const expected = flags | (+saving << 4) | (+blocked << 5);
        assert.equal(core.power(flags, percent), expected);
        assert.equal(core.power(flags | 0xfffffff0, percent), expected);
      }
    }
  });

  test(kind + ' supports nested Settings, wraps focus and protects the sleeping device', async t => {
    serve(t);
    const data = store();
    const core = await startCore(kind, data);
    core.save('Keep this');
    const actions: number[] = [];
    function expect(line: string, page: string, row: number) {
      const state = core.command(line, action => actions.push(action));
      assert.deepEqual([state.page, state.selection], [page, row], line);
      assert.equal(state.note, 'Keep this');
    }
    expect('settings', 'Settings', 0);
    expect('up', 'Settings', 6);
    expect('right', 'Finder', 0);
    expect('up', 'Finder', 1);
    expect('down', 'Finder', 0);
    expect('right', 'Finder', 1);
    expect('open', 'Finder', 1);
    expect('left', 'Finder', 0);
    expect('back', 'Settings', 6);
    expect('up', 'Settings', 5);
    expect('right', 'Calendar', 5);
    expect('home', 'Home', 5);
    expect('finder', 'Finder', 0);
    expect('home', 'Home', 3);
    expect('settings', 'Settings', 0);
    expect('up', 'Settings', 6);
    expect('up', 'Settings', 5);
    expect('up', 'Settings', 4);
    expect('open', 'Clock', 0);
    expect('back', 'Settings', 4);
    expect('up', 'Settings', 3);
    expect('up', 'Settings', 2);
    expect('open', 'Device', 0);
    expect('up', 'Device', 4);
    expect('right', 'Device', 0);
    expect('down', 'Device', 1);
    expect('left', 'Device', 0);
    expect('open', 'Device', 1);
    expect('back', 'Settings', 2);
    expect('down', 'Settings', 3);
    expect('right', 'Power', 0);
    expect('left', 'Power', 0);
    expect('open', 'Power', 0);
    expect('sensors-toggle', 'Power', 1);
    expect('right', 'Power', 1);
    expect('saver-toggle', 'Power', 0);
    expect('up', 'Power', 2);
    expect('down', 'Power', 0);
    expect('back', 'Settings', 3);
    expect('down', 'Settings', 4);
    expect('down', 'Settings', 5);
    expect('down', 'Settings', 6);
    expect('down', 'Settings', 0);
    expect('device', 'Device', 0);
    expect('home', 'Home', 3);
    expect('power', 'Power', 0);
    expect('up', 'Power', 2);
    expect('open', 'Sleep', 0);
    for (const wake of ['wake', 'open', 'back', 'home']) {
      for (const line of ['power', 'device', 'notes', 'settings', 'saver-toggle', 'up', 'timer']) {
        expect(line, 'Sleep', 0);
      }
      assert.throws(() => core.save('Discard'));
      expect(wake, 'Home', 3);
      expect('sleep', 'Sleep', 0);
    }
    assert.deepEqual(actions, [13, 13, 14, 14, 13]);
    assert.equal(data.getItem('tasc.core.note.v1'), 'Keep this');
  });

  test(kind + ' resolves app requirements from board, driver readiness and policy', async t => {
    serve(t);
    const core = await startCore(kind, store());
    const profile = capabilities(true, core);
    assert.deepEqual(profile.enabled, adapters.core);
    assert.ok(profile.unavailable.includes('gnss'));
    assert.equal(profile.app('Notes').has('keyboard'), true);
    assert.equal(profile.app('Clock').compatible, true);
    const guest = profile.check({ requires: ['display'], optional: ['gnss'] });
    assert.equal(guest.compatible, true);
    assert.equal(guest.has('gnss'), false);
    assert.equal(guest.has('touch'), false);
    assert.deepEqual(profile.check({ requires: ['gnss'], optional: [] }).missing, ['gnss']);
    for (const limited of [capabilities(false, core), capabilities(true, core, ['display', 'keyboard'])]) {
      assert.deepEqual(limited.app('Notes').missing, ['storage']);
      assert.equal(limited.app('Settings').compatible, true);
    }
    const reader = profile.check({ requires: ['display', 'monochrome'], optional: ['epaper', 'touch', 'color', 'grayscale'] });
    assert.ok(reader.compatible && reader.has('touch') && reader.has('epaper'));
    assert.equal(reader.has('color') || reader.has('grayscale'), false);
    assert.deepEqual(profile.check({ requires: ['color', 'partial-refresh'], optional: [] }).missing, ['color', 'partial-refresh']);
    const gnss = featureMask(['gnss']);
    assert.equal(core.enabled(featureMask(board.supported), gnss, gnss), gnss);
    assert.equal(core.enabled(featureMask(['display']), gnss, gnss), 0);
  });

  test(kind + ' executes the firmware menu and a validated write/readback in Wasm', async t => {
    serve(t);
    const data = store();
    const core = await startCore(kind, data);
    const initial = { page: 'Home', selection: 0, storage: true, note: '', identity: kind === 'rust' ? 1 : 2 };
    assert.deepEqual(core.state, initial);
    assert.equal(core.command('open').page, 'Status');
    assert.throws(() => core.command('open'));
    core.command('back');
    assert.equal(core.command('down').selection, 1);
    assert.equal(core.command('open').page, 'About');
    core.command('home');
    assert.equal(core.command('up').selection, 0);
    assert.equal(core.command('up').selection, 5);
    assert.equal(core.command('open').page, 'Calendar');
    assert.equal(core.command('back').selection, 5);
    assert.equal(core.command('up').selection, 4);
    assert.equal(core.command('open').page, 'Timer');
    assert.equal(core.command('back').selection, 4);
    assert.equal(core.command('up').selection, 3);
    assert.equal(core.command('open').page, 'Settings');
    const actions: number[] = [];
    for (const command of ['left', 'open', 'down', 'right', 'left', 'theme-next', 'text-prev'])
      core.command(command, action => actions.push(action));
    assert.deepEqual(actions, [9, 10, 12, 11, 12, 9]);
    assert.equal(core.state.selection, 0);
    assert.equal(core.command('back').selection, 3);
    assert.equal(data.values.size, 0);
    assert.throws(() => core.command('theme-next'));
    assert.equal(core.command('up').selection, 2);
    assert.equal(core.command('open').page, 'Notes');
    assert.equal(core.command('splash').page, 'Splash');
    assert.deepEqual(core.command('reboot'), initial);
    const text = '\ufeffCaffè → Torino\nGiovedì 🌍';
    assert.equal(core.save(text).note, text);
    assert.equal(core.command('reboot').note, text);
    assert.equal(core.command('notes').page, 'Notes');
    for (const bad of ['\0', '\t', '\r', '\u0080', '\ud800', 'è'.repeat(257)]) assert.throws(() => core.save(bad));
    assert.throws(() => core.command('note clear'));
    assert.throws(() => core.command('write bad'));
    assert.equal(core.state.note, text);
    assert.equal(core.state.storage, true);
    assert.equal(core.save('è'.repeat(256)).note, 'è'.repeat(256));
    assert.equal(core.save('A').note, 'A');
    assert.equal(core.save('').note, '');
    assert.equal(core.command('reboot').note, '');
    assert.deepEqual([...data.values.keys()], ['tasc.core.note.v1']);
  });

  test(kind + ' blocks unconfirmed writes and handles denied browser storage', async t => {
    serve(t);
    const disabled = await startCore(kind);
    assert.equal(disabled.state.storage, false);
    assert.throws(() => disabled.save('blocked'));
    const data = store();
    const core = await startCore(kind, data);
    core.save('saved');
    data.setItem = () => { throw Error('Quota'); };
    assert.throws(() => core.save('other'), /unconfirmed/);
    assert.equal(core.state.note, 'saved');
    assert.equal(core.state.storage, false);
    assert.equal(core.command('reboot').note, 'saved');
    data.setItem = key => data.values.set(key, 'different');
    assert.throws(() => core.save('changed'), /unconfirmed/);
    assert.equal(core.state.note, 'saved');
    assert.equal(core.state.storage, false);
    assert.equal(core.command('reboot').note, 'different');
    data.getItem = () => { throw Error('Denied'); };
    assert.equal(core.command('reboot').storage, false);
  });
}

test('Core selection shares a browser note while rejecting stale edits and mismatched binaries', async t => {
  serve(t);
  const data = store();
  const rust = await startCore('rust', data);
  rust.save('One');
  const tinygo = await startCore('tinygo', data);
  assert.equal(tinygo.state.note, 'One');
  tinygo.save('Two');
  assert.throws(() => rust.save('Three'), /unconfirmed/);
  assert.equal(rust.command('reboot').note, 'Two');
  assert.equal(rust.state.storage, true);
  t.mock.method(globalThis, 'fetch', async () => new Response(read('rust.wasm')));
  await assert.rejects(startCore('tinygo', data), /identity/);
});
