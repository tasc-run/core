// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parsePackage } from '../../firmware/apps/package.ts';
import { compileUI } from '../../sdk/tsx.ts';

const read = (file: string) => readFileSync(new URL(file, import.meta.url));
const layout = compileUI(read('ui.tsx').toString());
const manifest = JSON.parse(read('app.json').toString());

for (const [file, revision] of [['trail', 1], ['trail-go', 2]] as const) {
  const { wasm, manifest: actual } = parsePackage(read('dist/' + file + '.tasc'));
  const module = new WebAssembly.Module(new Uint8Array(wasm));

  function open() {
    const fix = [2, 41902800, 12496400, 1];
    const fields: number[] = [];
    const exports = new WebAssembly.Instance(module, { tasc: {
      device(service: number, field: number, value: number) {
        assert.equal(service, 1);
        assert.equal(value, 0);
        fields.push(field);
        return fix[field];
      },
    } }).exports as {
      memory: WebAssembly.Memory;
      _initialize?(): void;
      tasc_ui(): number;
      tasc_event(kind: number, key: number, state: number): number;
      tasc_view(state: number, field: number): number;
    };
    exports._initialize?.();
    const memory = Buffer.from(exports.memory.buffer);
    assert.equal(memory.length, 65536);
    assert.deepEqual(memory.subarray(exports.tasc_ui(), exports.tasc_ui() + 144), layout);
    function text(field: number, max: number) {
      const offset = exports.tasc_view(0, field);
      const bytes = memory.subarray(offset, offset + max + 1);
      const end = bytes.indexOf(0);
      assert.ok(end >= 0);
      assert.ok(bytes.subarray(end).every(c => c === 0));
      return bytes.toString('ascii', 0, end);
    }
    function press(key = '') {
      fields.length = 0;
      assert.equal(exports.tasc_event(key ? 7 : 0, key ? key.charCodeAt(0) : 0, 0), 0);
      return { caption: text(4, 20), value: text(3, 16) };
    }
    return { fix, fields, press };
  }

  test(file + ' asks only for the current fix and shows its source', () => {
    assert.deepEqual(actual, { ...manifest, revision });
    assert.deepEqual(WebAssembly.Module.imports(module), [{ module: 'tasc', name: 'device', kind: 'function' }]);
    assert.ok(!WebAssembly.Module.exports(module).some(e => /tasc_(data|sqlite|clipboard)/.test(e.name)));
    const { fix, press } = open();
    assert.deepEqual(press(), { caption: 'Simulated latitude', value: '41.902800' });
    assert.deepEqual(press('O'), { caption: 'Simulated longitude', value: '12.496400' });
    fix[3] = 2;
    fix[2] = -180000000;
    assert.deepEqual(press('R'), { caption: 'Receiver longitude', value: '-180.000000' });
    fix[1] = -1;
    assert.deepEqual(press('L'), { caption: 'Receiver latitude', value: '-0.000001' });
    fix[1] = 90000000;
    assert.equal(press('R').value, '90.000000');
    fix[1] = 0;
    assert.equal(press('R').value, '0.000000');
  });

  test(file + ' clears stale coordinates and ignores unavailable or malformed fixes', () => {
    const { fix, fields, press } = open();
    press();
    for (const [status, value] of [[0, 'GPS off'], [1, 'Searching'], [3, 'Stale fix'], [4, 'GPS blocked'], [8, 'Invalid fix']] as const) {
      fix[0] = status;
      assert.deepEqual(press('R'), { caption: 'Location', value });
      assert.deepEqual(fields, [0]);
    }
    fix[0] = 2;
    for (const [lat, lon, source] of [[1, 2, 0], [1, 2, 9], [-2147483648, 0, 1], [0, -180000001, 2], [90000001, 0, 1]]) {
      fix.splice(1, 3, lat, lon, source);
      assert.deepEqual(press('O'), { caption: 'Location', value: 'Invalid fix' });
    }
  });
}
