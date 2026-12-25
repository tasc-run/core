// SPDX-License-Identifier: MPL-2.0
// Development only. USB Serial/JTAG and the attached host must be trusted.
import { execFileSync } from 'node:child_process';
import { session } from './session.mjs';
import { closeSync, constants, fstatSync, openSync, readSync, writeSync } from 'node:fs';
import { stdin, stderr } from 'node:process';

async function readCode(label) {
  const code = Buffer.alloc(64);
  let length = 0;
  stdin.setRawMode(true);
  stderr.write(label + ' code (64 hex digits, hidden): ');
  try {
    input: for await (const chunk of stdin.iterator({ destroyOnReturn: false })) {
      try {
        for (const c of chunk) {
          if (c === 13 || c === 10) {
            if (length === code.length && code.some(c => c !== 48)) return code;
            break input;
          }
          if (c === 8 || c === 127) {
            if (length) code[--length] = 0;
            continue;
          }
          if (length === code.length || !(c >= 48 && c <= 57 || (c | 32) >= 97 && (c | 32) <= 102)) break input;
          code[length++] = c | 32;
        }
      } finally {
        chunk.fill(0);
      }
    }
    throw Error('Invalid input');
  } catch (error) {
    code.fill(0);
    throw error;
  } finally {
    stdin.pause();
    stdin.setRawMode(false);
    stderr.write('\n');
  }
}

function expect(fd, expected, observe) {
  const byte = Buffer.alloc(1);
  let line = '';
  const until = Date.now() + 60000;
  while (Date.now() < until) {
    if (!readSync(fd, byte, 0, 1, null)) continue;
    if (byte[0] === 13) continue;
    if (byte[0] !== 10) {
      if (line.length < 128) line += String.fromCharCode(byte[0]);
      continue;
    }
    if (line === expected) return;
    if (line.startsWith('SECURE ') || line === 'System degraded.') throw Error('Unexpected boot state');
    observe?.(line);
    line = '';
  }
  throw Error('Timeout');
}

async function waitEject(probe) {
  stdin.setRawMode(true);
  try {
    stderr.write('Keep the card inserted. Type radio for a status probe or eject to finish. Input stays hidden.\n');
    let command = '';
    for await (const chunk of stdin.iterator({ destroyOnReturn: false })) {
      for (const byte of chunk) {
        if (byte === 3 || byte === 4) return;
        if (byte === 13 || byte === 10) {
          if (command === 'eject') return;
          if (command === 'radio') probe();
          else if (command) stderr.write('Only radio and eject are accepted here.\n');
          command = '';
        } else if (byte === 8 || byte === 127) command = command.slice(0, -1);
        else if (command.length < 6) command += String.fromCharCode(byte);
      }
    }
  } finally {
    stdin.pause();
    stdin.setRawMode(false);
  }
}

async function run(fd, mode, access) {
  if (!fstatSync(fd).isCharacterDevice()) throw Error('Expected serial device');
  const stty = (...args) => execFileSync('stty', args, { stdio: [fd, 'pipe', 'pipe'] }).toString().trim();
  const original = stty('-g');
  try {
    stty('115200', 'raw', '-echo', '-hupcl', 'clocal', 'min', '0', 'time', '1');
    await session({
      readCode, waitEject,
      notice: text => stderr.write(text + '\n'),
      until: (expected, observe) => expect(fd, expected, observe),
      send(bytes) {
        const line = Buffer.concat([bytes, Buffer.from('\n')]);
        try {
          if (writeSync(fd, line) !== line.length) throw Error('Short write');
        } finally {
          line.fill(0);
        }
      },
    }, mode, access);
  } finally {
    stty(original);
  }
}

const [, , mode, port, access] = process.argv;
if (!stdin.isTTY || !stderr.isTTY || !port?.startsWith('/dev/') || process.argv.length > 5 ||
    !['--create', '--unlock', '--eject'].includes(mode) ||
    (access !== undefined && (mode === '--eject' || !['--cart-ro', '--cart-rw'].includes(access)))) {
  stderr.write('Usage: node tools/board/unlock.mjs --create|--unlock /dev/serial-port [--cart-ro|--cart-rw]\n' +
    '       node tools/board/unlock.mjs --eject /dev/serial-port\n');
  process.exitCode = 2;
} else {
  try {
    const fd = openSync(port, constants.O_RDWR | constants.O_NOCTTY);
    try { await run(fd, mode, access); } finally { closeSync(fd); }
  } catch {
    stderr.write('Operation not confirmed. Verify the trusted port, mode, bundled Notes and separate recovery codes.\n');
    if (access || mode === '--eject') stderr.write('Keep the card inserted until ejection is confirmed or power is off.\n');
    process.exitCode = 1;
  }
}
