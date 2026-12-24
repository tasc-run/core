// SPDX-License-Identifier: MPL-2.0
// Node runs the guests. Only the firmware can read or write NVS.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runDevice } from '/emulator/console.mjs';
import { buildImage } from '/emulator/flash.mjs';
import { launch } from './host.ts';

const layout = buildImage('build');
const folder = mkdtempSync(join(tmpdir(), 'tasc-guest-'));
const encode = text => new TextEncoder().encode(text);
const decode = bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

async function round(language, expected, next) {
  await runDevice('build', layout, join(folder, 'device.bin'), async device => {
    const restored = await device.snapshot('notes');
    let pending;
    const app = await launch(language, {
      read: () => encode(restored.note),
      write(bytes) { pending = bytes; return bytes.length; },
    });
    assert.equal(decode(app.load()), expected);
    const input = encode(next);
    assert.equal(app.save(input), input.length);
    assert.deepEqual(pending, input);
    // The guest stages its buffer synchronously. A write is durable only after
    // the device acknowledges it and the subsequent process reads it back.
    const response = await device.snapshot(input.length ? 'save' : 'clear', decode(pending));
    assert.equal(response.note, next);
    console.log(`PASS ${language} read ${encode(expected).length} bytes and wrote ${input.length} via UART`);
  });
}

const first = 'Caffè a Torino\nOre 08:30\nRust → Go';
const second = 'Tasc · Go → Rust\nDopo il riavvio 🌍';
try {
  await round('rust', '', first);
  await round('go', first, second);
  await round('rust', second, '');
} finally {
  rmSync(folder, { recursive: true, force: true });
}
