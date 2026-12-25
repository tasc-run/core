// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { session } from './session.mjs';

function terminal({ active = 'notes-rust', bundled = true, challenge = 'UNLOCK',
                    deny = '', equalCodes = false, interrupted = false } = {}) {
  const commands = [], notices = [], codeBuffers = [];
  const input = [];
  const io = {
    readCode(label) {
      const code = Buffer.alloc(64, label === 'Device' || equalCodes ? 'a' : 'b');
      codeBuffers.push(code);
      return code;
    },
    send(bytes) {
      const line = bytes.toString();
      if (/^\?[a-f0-9]{16}$/.test(line)) {
        input.push('SECURE ' + challenge + ' ' + line.slice(1));
        return;
      }
      if (/^a{64}[0-9a-f]{64}$/.test(line)) {
        input.push('SECURE READY', 'Storage: ready', 'PACKAGE ' + active + ' revision=1 requested=read,write access=write');
        if (bundled) input.push('INSTALLED notes-rust 1 read,write bundled 00000008 00000000');
        input.push('System ready.');
        return;
      }
      if (line === 'board radio') {
        commands.push(line);
        input.push('BOARD radio=ready');
        return;
      }
      if (line === 'feature storage.protected') {
        input.push('FEATURE storage.protected enabled');
        return;
      }
      if (!/^pm (cart (unlock b{64}|begin 1(19|27)|mount|eject)|launch notes-rust)$/.test(line))
        throw Error('Unexpected command');
      const command = line.replace(/unlock .+$/, 'unlock');
      commands.push(command);
      if (command === deny) input.push('PM ERROR denied');
      input.push('PM OK', 'PM END');
    },
    until(marker, observe) {
      while (input.length) {
        const line = input.shift();
        if (line === marker) return;
        if (line.startsWith('SECURE ')) throw Error('Unexpected boot state');
        observe?.(line);
      }
      throw Error('Missing acknowledgement');
    },
    notice: text => notices.push(text),
    waitEject() { if (interrupted) throw Error('Terminal closed'); },
  };
  return { io, commands, notices, codeBuffers };
}

for (const [access, flags] of [['--cart-ro', 127], ['--cart-rw', 119]]) {
  test(access + ' uses separate codes and ejects on exit', async () => {
    const { io, commands, notices, codeBuffers } = terminal();
    await session(io, '--unlock', access);
    assert.deepEqual(commands, ['pm cart begin ' + flags, 'pm cart unlock', 'pm cart mount', 'pm cart eject']);
    assert.equal(codeBuffers.length, 2);
    assert.ok(codeBuffers.every(code => code.every(byte => byte === 0)));
    assert.ok(!/[a-f0-9]{64}/.test(notices.join(' ')));
    assert.match(notices.at(-1), /confirmed cartridge ejection/);
  });
}

test('device-only enrollment does not touch the card', async () => {
  const { io, commands } = terminal({ challenge: 'CREATE' });
  await session(io, '--create');
  assert.deepEqual(commands, []);
});

test('wrong boot mode does not request any secret', async () => {
  const { io, codeBuffers } = terminal();
  await assert.rejects(session(io, '--create', '--cart-ro'), /boot state/);
  assert.equal(codeBuffers.length, 0);
});

test('bundled Notes is selected when needed and required before opening media', async () => {
  const other = terminal({ active: 'other' });
  await session(other.io, '--unlock', '--cart-ro');
  assert.equal(other.commands[0], 'pm launch notes-rust');
  const absent = terminal({ bundled: false });
  await assert.rejects(session(absent.io, '--unlock', '--cart-ro'), /Bundled Notes/);
  assert.equal(absent.codeBuffers.length, 1);
  assert.deepEqual(absent.commands, []);
});

test('refuse device code reuse before staging a cartridge', async () => {
  const { io, commands } = terminal({ equalCodes: true });
  await assert.rejects(session(io, '--unlock', '--cart-rw'), /Separate code/);
  assert.deepEqual(commands, []);
});

test('denial overrides an OK line and never reports a mount', async () => {
  const { io, commands, notices } = terminal({ deny: 'pm cart unlock' });
  await assert.rejects(session(io, '--unlock', '--cart-ro'), /did not confirm/);
  assert.deepEqual(commands, ['pm cart begin 127', 'pm cart unlock']);
  assert.ok(!notices.some(text => text.includes('mounted')));
});

test('terminal interruption still attempts a confirmed eject', async () => {
  const { io, commands } = terminal({ interrupted: true });
  await assert.rejects(session(io, '--unlock', '--cart-ro'), /Terminal closed/);
  assert.equal(commands.at(-1), 'pm cart eject');
});

test('eject-only session never requests keys and does not claim success after denial', async () => {
  const { io, notices, commands, codeBuffers } = terminal({ deny: 'pm cart eject' });
  await assert.rejects(session(io, '--eject'), /did not confirm/);
  assert.deepEqual(commands, ['pm cart eject']);
  assert.equal(codeBuffers.length, 0);
  assert.deepEqual(notices, []);
});

test('explicit radio status only after a successful mount, followed by confirmed eject', async () => {
  const { io, commands, notices } = terminal();
  io.waitEject = probe => probe();
  await session(io, '--unlock', '--cart-ro');
  assert.deepEqual(commands.slice(-3), ['pm cart mount', 'board radio', 'pm cart eject']);
  assert.ok(notices.includes('Radio status only. ready. No RF test.'));
});
