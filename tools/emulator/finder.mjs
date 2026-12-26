// SPDX-License-Identifier: MPL-2.0
// Two disposable, protected local devices. The simulated phones never use RF.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createUI } from '/simulator/wasm/ui.ts';
import { runDevice } from './console.mjs';
import { buildImage, cores } from './flash.mjs';

assert.equal(process.env.TASC_FROZEN, '1');
const layouts = await Promise.all(cores.map(core => buildImage(core)));
assert.deepEqual(layouts.map(l => l.core).sort(), ['rust', 'tinygo']);
const hashes = () => layouts.flatMap(({ build }) =>
  ['qemu_flash.bin', 'tasc.bin', 'tasc.elf'].map(file =>
    createHash('sha256').update(readFileSync(join(build, file))).digest('hex')));
const before = hashes();
const folder = mkdtempSync(join(tmpdir(), 'tasc-nearby-'));

async function check(layout) {
  const ui = await createUI(Uint8Array.from(readFileSync('/simulator/wasm/ui.wasm')).buffer);
  const secret = randomBytes(32);
  try {
    await runDevice(layout, join(folder, layout.core + '.bin'), async device => {
      let frames = 0;
      async function expect(command, state, result, blocked = false) {
        const frame = await device.snapshot(command);
        const context = layout.core + ' ' + command + ' ' + JSON.stringify(frame.finder);
        assert.equal(frame.finder.state, state, context);
        assert.equal(frame.finder.result, result, context);
        assert.equal(frame.finder.blocked, blocked, context);
        if (frame.runtime.page === 'Finder') {
          const pixels = ui.finder(frame.runtime.selection, frame.display.size, state, blocked);
          assert.equal(pixels.length, 9600);
          assert.ok(Buffer.from(frame.pixels, 'hex').equals(pixels), context + ' bitmap mismatch');
          frames++;
        }
        return frame.runtime;
      }
      const denied = 'unavailable';
      await expect('link-request-1', 0, denied);
      await expect('settings', 0);
      assert.equal((await expect('up', 0)).selection, 6);
      assert.equal((await expect('open', 0)).page, 'Finder');
      await expect('open', 1);
      await expect('right', 1);
      assert.equal((await expect('link-request-2', 34, 'pending')).selection, 0);
      await expect('open', 0);
      await expect('find-first', 1);
      await expect('link-request-1', 18, 'pending');
      await expect('link-request-2', 18, denied);
      await expect('right', 18);
      await expect('open', 19);
      await expect('link-scan-2', 19, denied);
      await expect('link-ring-1', 19, denied);
      await expect('link-scan-1', 147, 'found');
      await expect('link-ring-2', 147, denied);
      await expect('link-ring-1', 211, 'ringing');
      await expect('find-first', 147);
      await expect('link-away-1', 20, 'away');
      await expect('link-safety-2', 20, denied);
      await expect('link-ring-2', 20, denied);
      await wait(31000);
      await expect('link-safety-2', 21, 'alert');
      await expect('link-scan-2', 21, denied);
      await expect('link-ring-2', 85, 'ringing');
      await expect('link-return-1', 19, 'nearby');
      await expect('find-first', 22);
      await expect('link-scan-1', 22, denied);
      await expect('find-first', 19);
      await expect('find-second', 0);
      await expect('find-first', 1);
      await expect('link-request-2', 34, 'pending');
      await expect('find-second', 35);
      await expect('reboot', 0);
      await expect('link-scan-2', 0, denied);
      device.send('link-guest');
      await expect('finder', 0, undefined, true);
      await expect('link-request-1', 0, denied, true);
      assert.ok(frames >= 25);
      console.log(layout.core, frames, 'matching Finder bitmaps, consent, safety alert, guest isolation and restart OK');
    }, secret);
  } finally { secret.fill(0); }
}

try {
  const runs = await Promise.allSettled(layouts.map(check));
  for (const run of runs) if (run.status === 'rejected') throw run.reason;
  assert.deepEqual(hashes(), before);
  console.log('Both frozen firmware images, flash and ELF unchanged');
} finally { rmSync(folder, { recursive: true, force: true }); }
