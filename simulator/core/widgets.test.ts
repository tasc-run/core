// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { calculatorReleases, hitTest, moveFocus, openWidgets, readLayout } from './widgets.ts';

function release(kind: keyof typeof calculatorReleases) {
  const { url, pin } = calculatorReleases[kind];
  const bytes = Uint8Array.from(readFileSync(new URL('../../examples/calculator/dist/' + url.slice(3), import.meta.url))).buffer;
  return { bytes, pin };
}

test('the browser rejects unreviewed code and unavailable services', async () => {
  const { bytes, pin } = release('rust');
  await assert.rejects(openWidgets(bytes, pin, () => 1), /unavailable/);
  let flags = 9;
  const app = await openWidgets(bytes, pin, () => flags);
  flags = 1;
  assert.throws(() => app.press('5'), /unavailable/);
  new Uint8Array(bytes)[90] ^= 1;
  await assert.rejects(openWidgets(bytes, pin, () => 9), /Unrecognized/);
});

test('native hit regions, focus wrapping and malformed layouts', async () => {
  const { bytes, pin } = release('go');
  const app = await openWidgets(bytes, pin, () => 9);
  for (const size of [12, 14, 15, 17]) {
    assert.equal(hitTest(app, size, 229, 313), 19);
    assert.equal(hitTest(app, size, 230, 313), -1);
    assert.equal(hitTest(app, size, 10, 314), -1);
    assert.equal(hitTest(app, size, 10, 0), -1);
  }
  assert.equal(moveFocus(app, 0, 'up'), 16);
  assert.equal(moveFocus(app, 0, 'left'), 3);
  assert.equal(moveFocus(app, 3, 'right'), 0);
  for (const [offset, value] of [[4, 0], [5, 21], [6, 1], [30, app.descriptor[24]]]) {
    const bad = app.descriptor.slice();
    bad[offset] = value;
    assert.throws(() => readLayout(bad), /Invalid/);
  }
});

test('both releases share private history and never overwrite a newer tab', async () => {
  const store = new Map<string, string>();
  const load = (name: 'rust' | 'go') => {
    const { bytes, pin } = release(name);
    return openWidgets(bytes, pin, () => 9, {
      getItem: key => store.get(key) ?? null,
      setItem: (key, value) => { store.set(key, value); },
    });
  };
  const rust = await load('rust'), stale = await load('go');
  for (const key of '6*7=') rust.press(key);
  assert.equal(rust.copy(), '42');
  assert.equal(rust.paste('-1,5').value, '-1.5');
  assert.throws(() => rust.paste('1+1'));
  for (const key of '9+1=') stale.press(key);
  assert.equal(stale.persistent, false);
  assert.deepEqual([...store.keys()], ['tasc.app.calculator.data.v1']);
  const go = await load('go');
  assert.deepEqual(go.history('older'), { caption: '6 * 7', value: '42' });
  assert.equal(go.history('recall').value, '42');
  go.history('erase-history');
  assert.equal((await load('rust')).history('older').caption, 'No history');
});

test('Ledger widgets preserve the active edit when another tab saves a different page', async () => {
  const store = new Map<string, string>();
  const load = (file: string) => {
    const bytes = readFileSync(new URL('../../examples/ledger/dist/' + file + '.tasc', import.meta.url));
    return openWidgets(Uint8Array.from(bytes).buffer, bytes.subarray(-32).toString('hex'), () => 9, {
      getItem: key => store.get(key) ?? null,
      setItem: (key, value) => { store.set(key, value); },
    });
  };
  const first = await load('ledger'), stale = await load('ledger-go');
  first.press('8');
  first.press('f');
  assert.equal(first.press('l').value, '10000002560');
  stale.press('f');
  assert.equal(stale.persistent, false);
  assert.equal(stale.press('8').value, 'Save first');
  assert.equal(stale.press('q').value, '10000000010');
  assert.equal(stale.press('8').value, 'Save first');
  assert.deepEqual([...store.keys()], ['tasc.app.ledger.data.v1']);
  const reopened = await load('ledger-go');
  assert.equal(reopened.view().value, 'Empty');
  assert.equal(reopened.press('8').value, '10000002250');
  assert.equal(reopened.press('l').value, '10000002560');
});
