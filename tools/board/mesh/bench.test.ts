// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bench } from './bench.ts';
import { examples, installExamples } from './install.ts';
import { boardProtocol } from './bridge.ts';
import { session } from './session.ts';

const hex = (s: string) => Buffer.from(s).toString('hex');
function endpoint(response: (line: string) => string) {
  const commands: string[] = [];
  let reply = Buffer.alloc(0);
  let closed = false;
  return {
    commands, get closed() { return closed; },
    close() { closed = true; },
    read() { const bytes = reply; reply = Buffer.alloc(0); return bytes; },
    write(bytes: Buffer) {
      assert.equal(reply.length, 0, 'Pending response');
      assert.ok(bytes.length <= 128);
      const line = bytes.toString();
      commands.push(line);
      reply = Buffer.from(response(line));
    },
  };
}

test('installer preflights pins, transfers the exact local bytes and never upgrades', async () => {
  const packages = examples();
  assert.throws(() => examples(() => packages[1].bytes), /Unreviewed/);
  const changed = Buffer.from(packages[0].bytes);
  changed[60] ^= 1;
  assert.throws(() => examples(() => changed), /digest/);
  const board = endpoint(line => line.startsWith('home\n')
    ? 'NO EVENT\nDISPLAY 15 dark OK\n' : 'PM OK\nPM END\n');
  await installExamples(() => board);
  const queue = [...board.commands];
  for (const { id, bytes, digest } of packages) {
    assert.equal(queue.shift(), 'home\nevent-status\nprefs\n');
    assert.equal(queue.shift(), 'pm install ' + id + ' ' + bytes.length + ' ' + digest + '\n');
    let body = '';
    while (queue[0]?.startsWith('pm data ')) body += queue.shift()!.slice(8).trim();
    assert.equal(body, bytes.toString('hex'));
    assert.equal(queue.shift(), 'pm commit\n');
  }
  assert.deepEqual(queue, ['home\nevent-status\nprefs\n']);
  assert.ok(board.closed);
});

test('refused install stops without replacing existing apps', async () => {
  const board = endpoint(line => line.startsWith('home\n')
    ? 'NO EVENT\nDISPLAY 15 dark OK\n' : 'PM ERROR exists\nPM END\n');
  await assert.rejects(installExamples(() => board), /Install refused/);
  assert.equal(board.commands.length, 2);
  assert.ok(board.closed);
});

test('terminal limits apps and actions, never reports private fields until show', async () => {
  let app = '';
  const board = endpoint(line => {
    if (line.startsWith('pm launch ')) {
      app = line.trim().slice(10);
      return 'PM OK\nPM END\n';
    }
    const actions = app === 'trail' ? 'RLO' : app === 'mesh' ? 'MCRNBSXK' : 'MCLOKXRS';
    return 'WIDGET ' + app + ' 0 2 read ' + [actions, app, 'Private value', 'Private label'].map(hex).join(' ') +
      '\nDISPLAY 15 dark OK\n';
  });
  const control = bench(board);
  for (const name of ['trail', 'mesh', 'find-me']) {
    assert.doesNotMatch(await control('launch ' + name), /Private/);
    const key = name === 'trail' ? 'L' : 'M';
    assert.doesNotMatch(await control('key ' + key), /Private/);
    assert.equal(board.commands.at(-1), 'key-' + key.charCodeAt(0) + '\nevent-status\nprefs\n');
    assert.match(await control('show'), /Private label \| Private value/);
    if (name === 'mesh') {
      assert.doesNotMatch(await control('paste Hi there'), /Private/);
      assert.equal(board.commands.at(-1), 'paste-4869207468657265\nevent-status\nprefs\n');
    }
    const count = board.commands.length;
    for (const invalid of ['launch calculator', 'launch constructor', 'key A', 'key X\nbridge poll',
      'paste x\nreboot', 'pm remove mesh', 'bridge sent', 'paste ' + 'x'.repeat(17), 'key-77']) {
      assert.doesNotMatch(await control(invalid), /Private/);
    }
    if (name !== 'mesh') await control('paste rejected');
    assert.equal(board.commands.length, count);
  }
});

test('foreground mismatch disables inputs, unsafe control bytes are never rendered', async () => {
  let bad = false;
  const board = endpoint(line => line.startsWith('pm ') ? 'PM OK\nPM END\n' :
    (bad ? 'WIDGET mesh 0 2 read ' + hex('MCRNBSXK') + ' 4d 1b 31' :
      'WIDGET other 0 1 read 41 41 41 41') + '\nDISPLAY 15 dark OK\n');
  const control = bench(board);
  assert.match(await control('launch mesh'), /Unexpected/);
  assert.match(await control('key M'), /Launch/);
  bad = true;
  await control('launch mesh');
  await assert.rejects(control('show'), /Malformed widget/);
});

test('one shared UART serializes app control and polling without bypassing TX consent', async () => {
  const board = endpoint(line => {
    if (line === 'pm launch mesh\n') return 'PM OK\nPM END\n';
    if (line.includes('event-status')) return 'WIDGET mesh 0 2 read ' +
      hex('MCRNBSXK') + ' 4d 41 42\nDISPLAY 15 dark OK\n';
    if (line === 'bridge poll\n') return 'BRIDGE TX 4869\n';
    return 'BRIDGE OK\n';
  });
  const control = bench(board);
  const radioWrites: Buffer[] = [];
  const input = [Buffer.from('3e010005', 'hex'), Buffer.from('3e01000d', 'hex')];
  let asked = 0;
  await session({ protocol: 'meshcore', allowSOS: false }, {
    command: boardProtocol(board),
    running: () => input.length > 0 || !asked,
    now: Date.now,
    read: () => input.shift()!,
    write: bytes => radioWrites.push(bytes),
    async control() {
      await control('launch mesh');
      await control('key S');
    },
    async confirm(text) {
      asked++;
      assert.equal(text, 'Hi');
      return false;
    },
  });
  assert.equal(asked, 1);
  assert.deepEqual(board.commands, ['bridge 3\n', 'pm launch mesh\n', 'event-status\nprefs\n',
    'key-83\nevent-status\nprefs\n', 'bridge poll\n', 'bridge fail\n', 'bridge off\n']);
  assert.ok(radioWrites.every(packet => packet[3] !== 3));
});
