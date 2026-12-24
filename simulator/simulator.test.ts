import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { resolveTheme } from '../src/theme.ts';
import { createSimulator } from './server.ts';
import { loadTextSize, saveTextSize } from './caret.ts';
import { editRange, keyText, rows, shortcut } from './keyboard.ts';

test('device navigation works with the Pro keycaps without taking over Notes input', () => {
  for (const inMenu of [true, false]) {
    assert.equal(shortcut('Enter', 'Alt', inMenu), 'home');
    assert.equal(shortcut('Backspace', 'Alt', inMenu), 'back');
  }
  assert.equal(shortcut('Enter', null, true), 'open');
  assert.equal(shortcut('E', 'Alt', true), 'up');
  assert.equal(shortcut('X', 'Alt', true), 'down');
  assert.equal(shortcut('Enter', null, false), undefined);
  assert.equal(shortcut('Backspace', null, false), undefined);
  for (const key of ['E', 'X']) assert.equal(shortcut(key, 'Alt', false), undefined);
});
import { countdown, homeItems, load, move, remaining, save, timer, toggle } from './model.ts';

test('the 35-key Pro layout has two shifts, a numeric layer and a complete symbol layer', () => {
  assert.deepEqual(rows.map(row => row.length), [10, 10, 10, 5]);
  assert.deepEqual(rows[3], ['Shift', '0', 'Space', 'Sym', 'Shift']);
  assert.equal(rows[1].at(-1), 'Backspace');
  assert.equal(rows[2].at(-1), 'Enter');
  assert.equal([...'WERSDFZXC0'].map(key => keyText(key, 'Alt')).join(''), '1234567890');
  for (const key of rows.flat().filter(key => /^[A-Z]$/.test(key))) {
    assert.equal(keyText(key, null), key.toLowerCase());
    assert.equal(keyText(key, 'Shift'), key);
    assert.equal(keyText(key, 'Sym').length, 1);
  }
  assert.equal(keyText('Space', null), ' ');
  assert.equal(keyText('Enter', null), '\n');
});

test('keyboard respects selections and deletes graphemes without splitting UTF-16', () => {
  assert.deepEqual(editRange('abcd', 1, 3, 'x'), { start: 1, end: 3, text: 'x' });
  assert.deepEqual(editRange('abcd', 1, 3, 'Backspace'), { start: 1, end: 3, text: '' });
  assert.deepEqual(editRange('abc', 0, 0, 'Backspace'), { start: 0, end: 0, text: '' });
  for (const value of ['ae\u0301', 'a📓', 'a👩‍💻']) {
    assert.deepEqual(editRange(value, value.length, value.length, 'Backspace'), { start: 1, end: value.length, text: '' });
  }
});

test('both cartridges expose Notes and preserve app order with wrapping navigation', () => {
  assert.deepEqual(homeItems('Essential'), ['Notes', 'Clock', 'Cartridges', 'Settings']);
  assert.deepEqual(homeItems('Focus'), ['Timer', 'Notes', 'Cartridges', 'Settings']);
  assert.equal(move(0, -1, 4), 3);
  assert.equal(move(3, 1, 4), 0);
  assert.equal(move(1, 1, 2), 0);
});

test('switches and reloads preserve the same note, including literal markup', () => {
  const values = new Map<string, string>();
  const storage: Pick<Storage, 'getItem' | 'setItem'> = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  const state = load(storage);
  state.note = 'Two lines\n<script>literal text</script>';
  assert.ok(save(storage, state));
  state.cartridge = 'Focus';
  state.theme = 'dark';
  assert.ok(save(storage, state));
  assert.deepEqual(load(storage), state);
  assert.equal(values.size, 1);
  assert.equal(values.get('tasc.simulator.v1'), JSON.stringify(state));
});

test('storage denial, corruption and unknown cartridge IDs do not prevent boot', () => {
  const defaults = { theme: 'system', cartridge: 'Essential', note: '' } as const;
  assert.deepEqual(load(undefined), defaults);
  assert.deepEqual(load({ getItem: () => '{' }), defaults);
  assert.deepEqual(load({ getItem: () => '{"cartridge":"__proto__","theme":"custom","note":42}' }), defaults);
  assert.equal(save({ setItem() { throw new Error('quota'); } }, defaults), false);
});

test('pause, resume and tab suspension use elapsed time without drift', () => {
  let clock = timer(1);
  assert.equal(countdown(remaining(clock, 1000)), '01:00');
  clock = toggle(clock, 1000);
  assert.equal(countdown(remaining(clock, 1001)), '01:00');
  clock = toggle(clock, 2500);
  assert.equal(remaining(clock, 9000), 58500);
  clock = toggle(clock, 9000);
  assert.equal(countdown(remaining(clock, 67499)), '00:01');
  assert.equal(countdown(remaining(clock, 100000)), '00:00');
  assert.equal(remaining(toggle(clock, 100000), 100000), 60000);
  assert.throws(() => timer(-1), RangeError);
});

test('Settings reads the existing text preference without a selector and handles unavailable storage', () => {
  const values = new Map([['tasc.system.text-size.v1', '14']]);
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  assert.deepEqual(loadTextSize(storage), { size: 14, saved: true });
  for (const size of [12, 14, 15, 17]) {
    assert.equal(saveTextSize(storage, size), true);
    assert.equal(loadTextSize(storage).size, size);
  }
  assert.equal(values.size, 1);
  assert.equal(loadTextSize({ getItem: () => '99' }).size, 15);
  const blocked = () => { throw Error('Storage disabled'); };
  assert.deepEqual(loadTextSize({ getItem: blocked }), { size: 15, saved: false });
  assert.equal(saveTextSize({ ...storage, setItem: blocked }, 12), false);
  assert.equal(saveTextSize({ ...storage, setItem: () => {} }, 12), false);
  assert.equal(saveTextSize(undefined, 14), false);
});

test('loopback server exposes the prototype and Core palettes only', async t => {
  const server = createSimulator();
  t.after(() => { server.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const get = (path: string, method = 'GET') => fetch('http://127.0.0.1:' + address.port + path, { method });
  const page = await get('/');
  assert.match(page.headers.get('content-security-policy') ?? '', /connect-src 'none'/);
  const html = await page.text();
  assert.match(html, /<title>Tasc/);
  const paths = Array.from(html.matchAll(/(?:href|src)="(.*?)"/g), match => match[1]);
  for (const path of [...paths, '/model.ts', '/keyboard.ts', '/wordmark.svg', '/device.ts', '/profile.ts', '/lab.ts']) {
    assert.ok(path.startsWith('/'));
    const response = await get(path);
    assert.equal(response.status, 200);
    assert.ok((await response.text()).length);
  }
  const css = await (await get('/tokens.css')).text();
  for (const theme of ['light', 'dark']) assert.ok(css.includes('--paper:' + resolveTheme(theme).canvas));
  assert.equal((await get('/app.ts', 'HEAD')).headers.get('content-type'), 'text/javascript; charset=utf-8');
  const core = await get('/core/');
  assert.match(core.headers.get('content-security-policy') ?? '', /'wasm-unsafe-eval'/);
  const coreHtml = await core.text();
  assert.match(coreHtml, /System Core/);
  for (const screen of [html, coreHtml]) {
    assert.match(screen, /id="hardware-lab"><summary>Hardware lab<\/summary>/);
    assert.match(screen, /class="device-model">LILYGO T-Deck Pro</);
    assert.match(screen, /Device &amp; display/);
    assert.match(screen, /id="enabled-features"/);
    assert.doesNotMatch(screen, /id="(?:theme|text-size)"/);
    for (const area of screen.matchAll(/<(header|aside)\b[^>]*>([\s\S]*?)<\/\1>/g))
      assert.doesNotMatch(area[2], /<select\b/);
    assert.match(screen, /id="panel-width"/);
  }
  const settings = html.match(/<section id="settings"[\s\S]*?<\/section>/)?.[0] ?? '';
  assert.match(settings, /id="appearance"/);
  assert.match(settings, /id="device-size"/);
  assert.match(coreHtml, /<button>Settings<\/button>/);
  for (const kind of ['rust','tinygo','ui','panel']) {
    const module = await get('/wasm/' + kind + '.wasm');
    assert.equal(module.headers.get('content-type'), 'application/wasm');
    assert.ok(WebAssembly.validate(await module.arrayBuffer()));
  }
  assert.equal((await get('/wasm/build.mjs')).status, 404);
  assert.equal((await get('/server.ts')).status, 404);
  assert.equal((await get('/firmware/drivers/device.ts')).status, 404);
  assert.equal((await get('/lab.test.ts')).status, 404);
  assert.equal((await get('/src/theme.ts')).status, 404);
  assert.equal((await get('/%2e%2e%2f.git/config')).status, 404);
  assert.equal((await get('/', 'POST')).status, 405);
});
