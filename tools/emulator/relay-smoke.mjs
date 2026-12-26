// SPDX-License-Identifier: MPL-2.0
// Local QEMU only. No physical serial port or radio.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { createFindOwner, sealWitness } from '/simulator/find-link.ts';
import { qemuCommand } from './flash.mjs';

const build = process.argv[2] ?? 'build/relay';
assert.ok(readFileSync(join(build, 'relay.elf')).includes('tasc_find_route'));
const { flash_files } = JSON.parse(readFileSync(join(build, 'flasher_args.json')));
const image = Buffer.alloc(0x400000, 255);
for (const [offset, file] of Object.entries(flash_files)) {
  const part = readFileSync(join(build, file));
  assert.equal(part.copy(image, Number(offset)), part.length);
}
const root = mkdtempSync(join(tmpdir(), 'tasc-relay-'));
const path = join(root, 'flash.bin');

async function boot(exercise) {
  const [bin, ...args] = qemuCommand(build, path, true);
  const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(child, 'close');
  const timeout = setTimeout(() => child.kill(), 45000);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function check(command, expected) {
    if (command) child.stdin.write(command + '\n');
    for (;;) {
      const { value, done } = await lines.next();
      assert.ok(!done, 'Relay stopped unexpectedly');
      if (!command && !value.startsWith('status ')) continue;
      assert.equal(value, expected);
      return value;
    }
  }
  try {
    await check(null, 'status off');
    await exercise(check);
  } finally {
    clearTimeout(timeout);
    child.kill();
    await closed;
  }
  assert.ok(readFileSync(path).equals(image), 'Bench firmware changed flash');
}

try {
  writeFileSync(path, image);
  const owner = await createFindOwner();
  const fix = { latE5: 1234500, lonE5: 678900, accuracyM: 25 };
  const packet = await (await owner.issue(0)).seal(fix);
  const witness = await sealWitness(await owner.issue(0), fix, 0);
  const forwarded = [];
  await boot(async check => {
    await check('receive 0 0 ' + packet, 'drop policy');
    await check('enable R3', 'drop command');
    await check('enable R1\r', 'status R1');
    await check('status', 'status R1');
    for (const bad of [packet.slice(2), packet + '00', 'A' + packet.slice(1),
      packet.slice(0, 32) + '0102' + packet.slice(36), witness.slice(0, 60) + '03' + witness.slice(62),
      'a'.repeat(310) + 'enable R2', '\0' + packet]) {
      await check('receive 0 0 ' + bad, 'drop format');
    }
    for (const fields of ['-1 0', '00 0', '1  1', '4294967296 0', '0 4294967296']) {
      await check('receive ' + fields + ' ' + packet, 'drop format');
    }
    for (const fields of ['900 0', '0 2', '4294967295 0']) {
      await check('receive ' + fields + ' ' + packet, 'drop policy');
    }
    for (const p of [packet, witness]) {
      const out = await check('receive 10 0 ' + p, 'forward 10 1 ' + p);
      forwarded.push(out.slice('forward '.length));
      await check('receive 11 1 ' + p, 'drop policy');
    }
    await check('disable', 'status off');
    await check('receive 0 0 ' + packet, 'drop policy');
    await check('enable R1', 'status R1');
    const changed = packet.slice(0, -2) + (packet.endsWith('bb') ? 'cc' : 'bb');
    await check('receive 12 0 ' + changed, 'drop policy');
  });
  await boot(async check => {
    await check('enable R2', 'status R2');
    for (const [index, report] of forwarded.entries()) {
      const p = report.split(' ')[2];
      const out = await check('receive ' + report, 'forward 10 2 ' + p);
      const opened = await owner.open(out.split(' ')[3], 10);
      assert.equal(opened?.kind, index ? 'witness' : 'device');
      assert.deepEqual(opened.fix, fix);
    }
    const synthetic = i => i.toString(16).padStart(32, '0') + packet.slice(32);
    for (let i = 0; i < 30; i++) {
      await check('receive 1 1 ' + synthetic(i), 'forward 1 2 ' + synthetic(i));
    }
    await check('receive 1 1 ' + synthetic(30), 'drop full');
    await check('receive 1 1 ' + packet, 'drop policy');
  });
  await boot(async check => {
    await check('status', 'status off');
    await check('enable R1', 'status R1');
    await check('receive 899 0 ' + packet, 'forward 899 1 ' + packet);
    await wait(1200);
    await check('receive 0 0 ' + packet, 'drop policy');
  });
  console.log('PASS', build, 'R1 → R2, sealed device and witness reports, consent, expiry, replay, capacity, cold boot, unchanged flash');
} finally { rmSync(root, { recursive: true, force: true }); }
