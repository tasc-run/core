// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parsePackage } from '../../firmware/apps/package.ts';
import { compileUI } from '../../sdk/tsx.ts';
import { openWidgets, type WidgetApp } from '../../simulator/core/widgets.ts';

const read = (file: string) => readFileSync(new URL(file, import.meta.url));
const layout = compileUI(read('ui.tsx').toString());
const manifest = JSON.parse(read('app.json').toString());

function press(app: WidgetApp, keys: string) {
  for (const key of keys) app.press(key);
  return app.view();
}

// Independently calculate the nearest thousandth from an exact rational.
function expected(top: bigint, bottom: bigint) {
  const magnitude = top < 0n ? -top : top;
  const rounded = (2n * magnitude + bottom) / (2n * bottom);
  const fraction = String(rounded % 1000n).padStart(3, '0').replace(/0+$/, '');
  return (top < 0n && rounded ? '-' : '') + String(rounded / 1000n) + (fraction ? '.' + fraction : '');
}

for (const [file, revision] of [['units', 1], ['units-go', 2]] as const) {
  const bytes = read('dist/' + file + '.tasc');
  const { wasm, digest, manifest: actual } = parsePackage(bytes);
  const open = () => openWidgets(new Uint8Array(bytes).buffer, digest, () => 15);

  test(file + ' ships the shared grid without persistence or imports', async () => {
    assert.deepEqual(actual, { ...manifest, revision });
    const module = new WebAssembly.Module(new Uint8Array(wasm));
    assert.deepEqual(WebAssembly.Module.imports(module), []);
    const instance = new WebAssembly.Instance(module);
    assert.equal((instance.exports.memory as WebAssembly.Memory).buffer.byteLength, 65536);
    assert.equal(instance.exports.tasc_data, undefined);
    const app = await open();
    assert.deepEqual(Buffer.from(app.descriptor), layout);
    assert.equal(app.buttons.map(b => b.action).join(''), 'CB~S789K456W123T0.LM');
    assert.deepEqual(app.view(), { caption: '0 km > mi', value: '0 mi' });
    assert.deepEqual(press(app, '10'), { caption: '10 km > mi', value: '6.214 mi' });
    assert.equal(app.copy(), '6.214');
    assert.deepEqual(press(app, 'C32TS'), { caption: '32 F > C', value: '0 C' });
    assert.deepEqual(press(app, 'C40~T'), { caption: '-40 C > F', value: '-40 F' });
    assert.deepEqual(press(app, 'C12.500L'), { caption: '12.500 L > gal', value: '3.302 gal' });
    assert.equal(press(app, 'BBBB').caption, '12 L > gal');
    assert.equal(press(app, 'C1WS').value, '0.454 kg');
    assert.equal((await open()).view().caption, '0 km > mi');
  });

  test(file + ' rejects malformed or oversized input without copying a stale result', async () => {
    const app = await open();
    assert.equal(app.paste('+.5').value, '0.311 mi');
    assert.equal(app.paste('-1,200').caption, '-1.200 km > mi');
    for (const input of ['-', '.', '+.', '-,', '1..2', '1.,', '1.0001', '1234567', '2e3', ' 3', '3x']) {
      assert.deepEqual(app.paste(input), { caption: '-1.200 km > mi', value: 'Invalid input' });
      assert.throws(() => app.copy(), /Nothing to copy/);
    }
    assert.equal(press(app, 'B').caption, '-1.20 km > mi');
    for (const keys of ['C1..', 'C0.1234', 'C1234567']) {
      assert.equal(press(app, keys).value, 'Invalid input');
      assert.throws(() => app.copy(), /Nothing to copy/);
    }
    assert.equal(press(app, 'C').value, '0 mi');
  });

  test(file + ' converts all ten directions with signed integer rounding', async () => {
    const app = await open();
    for (const [key, a, b, offset] of [
      ['K', 15625n, 25146n, 0n], ['W', 100000000n, 45359237n, 0n],
      ['T', 9n, 5n, 160000n], ['L', 125000000n, 473176473n, 0n],
      ['M', 1250n, 381n, 0n],
    ] as const) {
      app.press(key);
      for (const reverse of [false, true]) {
        if (reverse) app.press('S');
        for (const input of ['0.000', '-0.001', '0.001', '12.573', '-12.573', '32.000', '999999.999', '-999999.999']) {
          const x = BigInt(input.replace('.', ''));
          app.paste(input);
          const target = reverse ? expected(x * b - offset, a) : expected(x * a + offset, b);
          assert.equal(app.copy(), target, key + ' ' + input);
          assert.equal(app.view().value.split(' ')[0], target);
        }
      }
    }
  });
}
