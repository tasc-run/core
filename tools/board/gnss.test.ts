// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectReceiver } from './gnss.ts';

function fixture(...replies: string[]) {
  const commands: string[] = [];
  const wire = {
    read: () => Buffer.from(replies.shift() + '\r\n'),
    write: (bytes: Buffer) => { commands.push(bytes.toString().trim()); },
  };
  return { wire, commands };
}

test('show only receiver state, discard unrelated lines and shut down on interrupt', async () => {
  const { wire, commands } = fixture('BOARD OK', 'private\nBOARD gps=fresh utc=paired', 'BOARD OK');
  const stop = new AbortController();
  const output: string[] = [];
  await inspectReceiver(wire, '38400', stop.signal, value => { output.push(value); stop.abort(); });
  assert.deepEqual(output, ['gps=fresh utc=paired']);
  assert.deepEqual(commands, ['board gps on', 'board status', 'board gps off']);
});

test('reject malformed replies and leave a refused session alone', async () => {
  const stop = new AbortController();
  const { wire, commands } = fixture('BOARD OK', 'BOARD gps=private', 'BOARD OK');
  await assert.rejects(inspectReceiver(wire, '9600', stop.signal, assert.fail), /Receiver stopped/);
  assert.deepEqual(commands, ['board gps 9600', 'board status', 'board gps off']);
  const denied = fixture('BOARD ERROR');
  await assert.rejects(inspectReceiver(denied.wire, '38400', stop.signal, assert.fail), /unavailable/);
  assert.deepEqual(denied.commands, ['board gps on']);
});
