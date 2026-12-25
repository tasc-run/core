// SPDX-License-Identifier: MPL-2.0
// Development board binaries, disposable QEMU flash. No SPI, GPIO or physical media.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { qemuCommand } from './flash.mjs';

const root = mkdtempSync(join(tmpdir(), 'tasc-board-'));
const flash = join(root, 'test.bin');
const key = randomBytes(32);
async function boot(build, prompt, expected, code = key) {
  const [bin, ...args] = qemuCommand(build, flash, true);
  const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(child, 'close');
  const timeout = setTimeout(() => child.kill(), 60000);
  let asked = false, ready = false;
  const challenge = randomBytes(8).toString('hex');
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      if (line === 'BOARD CONSOLE') child.stdin.write('?' + challenge + '\n');
      if (/^SECURE (CREATE|UNLOCK)/.test(line)) {
        assert.equal(line, prompt + ' ' + challenge);
        assert.equal(asked, false);
        asked = true;
        child.stdin.write(Buffer.concat([code, randomBytes(32)]).toString('hex') + '\n');
      }
      if (line === 'SECURE READY') ready = true;
      if (line === 'SECURE DENIED' || line === 'System ready.' || line === 'System degraded.') {
        assert.equal(line, expected);
        assert.equal(asked, Boolean(prompt));
        assert.equal(ready, expected === 'System ready.');
        return;
      }
    }
    throw Error('Board firmware did not complete boot');
  } finally {
    clearTimeout(timeout);
    child.kill();
    await closed;
  }
}

try {
  const builds = process.argv.slice(2).filter(path => existsSync(join(path, 'tasc.elf')));
  assert.ok(builds.length, 'Pass a board build directory');
  for (const build of builds) {
    assert.match(readFileSync(join(build, 'CMakeCache.txt'), 'utf8'), /^TASC_UART_FIXTURE:(?:BOOL|UNINITIALIZED)=ON$/m,
      'Use a separate -DTASC_UART_FIXTURE=ON build. Physical USB consoles cannot run under QEMU.');
    const elf = readFileSync(join(build, 'tasc.elf'));
    assert.ok(elf.includes('tdeck_sd_mount') && !elf.includes('ram_card_mount'));
    const image = Buffer.alloc(0x400000, 255);
    const { flash_files } = JSON.parse(readFileSync(join(build, 'flasher_args.json')));
    for (const [offset, file] of Object.entries(flash_files)) {
      const bytes = readFileSync(join(build, file));
      assert.equal(bytes.copy(image, Number(offset)), bytes.length);
    }
    writeFileSync(flash, image);
    await boot(build, 'SECURE CREATE', 'System ready.');
    await boot(build, 'SECURE UNLOCK', 'System ready.');
    const saved = readFileSync(flash);
    await boot(build, 'SECURE UNLOCK', 'SECURE DENIED', randomBytes(32));
    assert.ok(readFileSync(flash).equals(saved));
    image[0x110000] = 0;
    writeFileSync(flash, image);
    await boot(build, null, 'SECURE DENIED');
    assert.ok(readFileSync(flash).equals(image));
    console.log('PASS', build, 'protected enrollment, reboot, wrong key and legacy refusal in QEMU');
  }
} finally {
  key.fill(0);
  rmSync(root, { recursive: true, force: true });
}
