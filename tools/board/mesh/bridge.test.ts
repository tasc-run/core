// SPDX-License-Identifier: MPL-2.0
// These tests inject in-memory serial streams. Never open a port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardProtocol, lines, options, receiverLines } from './bridge.ts';
import { companion, decoder, incoming, outgoing } from './codec.ts';
import { forward, parseFix, session } from './session.ts';

const hex = (s: string) => Buffer.from(s.replaceAll(' ', ''), 'hex');
const args = ['--enable', '--tasc', '/dev/cu.usbmodemT', '--radio', '/dev/ttyACM0', '--protocol', 'meshtastic'];
const config = options(args);
const mc = options([...args.slice(0, -1), 'meshcore', '--consume-inbox']);
const sos = options([...args, '--gps', '/dev/ttyUSB0', '--allow-sos']);
const onboard = options([...args, '--onboard-gps', '--allow-sos']);
const now = Date.UTC(2026, 11, 25, 12, 35, 19);
const gga = '$GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47';
const fix = parseFix(gga, now)!;
const tx = (text: string) => 'BRIDGE TX ' + Buffer.from(text).toString('hex');
function sentence(body: string) {
  return '$' + body + '*' + Buffer.from(body).reduce((a, b) => a ^ b, 0).toString(16).padStart(2, '0');
}

test('explicit, distinct USB ports and separate MeshCore queue and SOS consent', () => {
  for (const invalid of [args.slice(1), [...args, '--enable'], [...args, '--allow-sos'],
    [...args, '--gps', '/dev/ttyACM0'], [...args, '--gps', '/tmp/mock'], [...args, '--consume-inbox'],
    [...args.slice(0, -1), 'meshcore'], [...args, '--gps-baud', '9600'],
    [...args, '--gps', '/dev/ttyUSB0', '--onboard-gps'], [...args, '--onboard-gps', '--onboard-gps'],
    [...args, '--onboard-gps', '--gps-baud', '115200']])
    assert.throws(() => options(invalid));
  assert.equal(sos.allowSOS, true);
  assert.equal(sos.baud, '9600');
  assert.equal(onboard.baud, '38400');
  assert.equal(mc.protocol, 'meshcore');
});

test('serial line fragments, noise, oversized lines and non-ASCII bytes', () => {
  const input = [Buffer.from('BRID'), Buffer.from('GE OK\r\n' + 'x'.repeat(160) + 'BRIDGE OK\n'),
    hex('ff 42 52 49 44 47 45 20 4f 4b 0a')];
  const read = lines(() => input.shift()!);
  assert.deepEqual(read(), []);
  assert.deepEqual(read(), ['BRIDGE OK']);
  assert.deepEqual(read(), []);
});

test('Meshtastic ToRadio and FromRadio, channel zero broadcast text only', () => {
  const outgoingBytes = hex('94c3 0010 0a0e 15ffffffff 2207 0801 1203 486921');
  assert.deepEqual(outgoing('meshtastic', 'Hi!', 0), outgoingBytes);
  const dec = decoder('meshtastic');
  const message = hex('94c3 0010 120e 15ffffffff 2207 0801 1203 486921');
  assert.deepEqual(dec(hex('41 94c3 0201 94')), []);
  const [a, b] = dec(Buffer.concat([message.subarray(1), message]));
  assert.equal(incoming('meshtastic', a), 'Hi!');
  assert.deepEqual(a, b);
  assert.equal(incoming('meshtastic', hex('1219 15ffffffff 2207 0801 1203 486921 60 9cffffffffffffffff01')), 'Hi!');
  for (const bad of ['1210 15ffffffff 1801 2207 0801 1203 486921', '120e 1501000000 2207 0801 1203 486921',
    '120e 15ffffffff 2207 0803 1203 486921', '120e 15ffffffff 2207 0801 1203 48ff21',
    '1212 15ffffffff 18011800 2207 0801 1203 486921', '12ff', '120e 15ffffffff 2207 0801 12ff 486921',
    '120e 15ffffffff 21 0801 1204 48692121'])
    assert.equal(incoming('meshtastic', hex(bad)), undefined);
  const writes: Buffer[] = [];
  const radio = companion('meshtastic', 150, b => writes.push(b));
  radio.start();
  assert.deepEqual(writes[0], hex('94c3 0003 189601'));
  assert.deepEqual(radio.read(Buffer.concat([hex('94c30002 3801'), message])), []);
  assert.deepEqual(radio.read(Buffer.concat([hex('94c30003 389601'), message])), ['Hi!']);
  radio.heartbeat();
  radio.close();
  assert.deepEqual(writes.slice(1), [hex('94c30002 3a00'), hex('94c30002 2001')]);
});

test('MeshCore little-endian channel-zero TX and standard/V3 RX, skipping DMs and other channels', () => {
  assert.deepEqual(outgoing('meshcore', 'Hello', 1234567890), hex('3c0c00 030000 d2029649 48656c6c6f'));
  const dec = decoder('meshcore');
  assert.deepEqual(dec(hex('3e ff01 3e 0a')), []);
  const [a, b] = dec(hex('00 08 00ff00 00000000 4869 3e0d00 11 ff0000 000200 00000000 4869'));
  for (const body of [a, b]) assert.equal(incoming('meshcore', body), 'Hi');
  for (const bad of ['08 01ff00 00000000 4869', '08 00ff01 00000000 4869', '07 00ff00 00000000 4869',
    '11 ff0000 010200 00000000 4869', '08 00ff00 00000000 4800'])
    assert.equal(incoming('meshcore', hex(bad)), undefined);
  for (const text of ['', ' ', '\n', 'a'.repeat(49), 'ß']) assert.throws(() => outgoing('meshcore', text, 0));
});

test('GPS UTC, checksum, half-up rounding, sign, midnight, stale and simulated fixes', () => {
  assert.equal(fix.sos, 'SOS 48.117300 11.516667');
  assert.equal(fix.until, now + 30000);
  assert.equal(parseFix(gga, now + 30000), undefined);
  assert.equal(parseFix(gga, now - 1000), undefined);
  assert.equal(parseFix(gga.replace('*47', '*48'), now), undefined);
  const base = 'GNGGA,235959.50,0000.0000300,S,00100.000,W,2,08,0.9,1,M,1,M,,';
  const rollover = Date.UTC(2026, 11, 26);
  assert.equal(parseFix(sentence(base), rollover)?.sos, 'SOS -0.000001 -1.000000');
  for (const bad of [base.replace(',2,', ',8,'), base.replace(',2,', ',0,'), base.replace('00100', '18100'),
    base.replace('0000.', '0060.'), base.replace('235959', '246060'), base.replace(',S,', ',E,')])
    assert.equal(parseFix(sentence(bad), rollover), undefined);
});

function mock() {
  const commands: string[] = [], writes: Buffer[] = [], confirmations: boolean[] = [];
  return {
    commands, writes, confirmations,
    io: {
      now: () => now, running: () => true, gps: (): string[] => [],
      command: async (line: string) => { commands.push(line); return 'BRIDGE OK'; },
      read: (): Buffer => Buffer.alloc(0),
      write: (data: Buffer) => { writes.push(data); },
      confirm: async (_text: string, emergency: boolean) => { confirmations.push(emergency); return true; },
    },
  };
}

test('never retransmit on failed consent, serial failure or lost board receipt', async () => {
  const refused = mock();
  refused.io.confirm = async () => false;
  await forward(config, refused.io, tx('Hi'));
  assert.deepEqual(refused.commands, ['bridge fail']);
  assert.deepEqual(refused.writes, []);
  const stale = mock();
  stale.io.command = async line => {
    stale.commands.push(line);
    return line === 'bridge check' ? 'BRIDGE ERROR' : 'BRIDGE OK';
  };
  await forward(config, stale.io, tx('Hi'));
  assert.deepEqual(stale.commands, ['bridge check', 'bridge fail']);
  assert.equal(stale.writes.length, 0);
  const broken = mock();
  broken.io.write = bytes => { broken.writes.push(bytes); throw Error('partial write'); };
  await assert.rejects(forward(config, broken.io, tx('Hi')), /partial/);
  assert.equal(broken.writes.length, 1);
  assert.equal(broken.commands.at(-1), 'bridge fail');
  const lost = mock();
  lost.io.command = async line => line === 'bridge sent' ? 'BRIDGE ERROR' : 'BRIDGE OK';
  await assert.rejects(forward(config, lost.io, tx('Hi')), /rejected/);
  assert.equal(lost.writes.length, 1);
});

test('SOS requires exact fresh receiver coordinates, dedicated opt-in and live consent', async () => {
  const denied = mock();
  for (const text of ['SOS', 'TEST SOS 1', 's.o.s', 'a S0S', 'test GPS', '41.20,12.30', 'SIMULATED', 'MAYDAY', 'SOS 1 2'])
    await forward(sos, denied.io, tx(text), fix);
  await forward(config, denied.io, tx(fix.sos), fix);
  await forward(sos, denied.io, tx(fix.sos));
  await forward(config, denied.io, 'BRIDGE TX ff');
  assert.equal(denied.writes.length, 0);
  assert.equal(denied.confirmations.length, 0);
  assert.ok(denied.commands.every(c => c === 'bridge fail'));
  const expired = mock();
  expired.io.confirm = async () => { expired.io.now = () => fix.until; return true; };
  await forward(sos, expired.io, tx(fix.sos), fix);
  assert.equal(expired.writes.length, 0);
  const lost = mock();
  const chunks = [Buffer.from(gga + '\n' + 'x\n'.repeat(600)), Buffer.from('$GPGGA,invalid\n')];
  lost.io.gps = receiverLines(() => chunks.shift() ?? Buffer.alloc(0));
  assert.throws(receiverLines(() => Buffer.alloc(1024)), /backlog/);
  await forward(sos, lost.io, tx(fix.sos), fix);
  assert.deepEqual(lost.commands, ['bridge lost', 'bridge fail']);
  assert.equal(lost.writes.length, 0);
  const approved = mock();
  await forward(sos, approved.io, tx(fix.sos), fix);
  assert.deepEqual(approved.confirmations, [true]);
  assert.equal(approved.writes.length, 1);
  assert.deepEqual(approved.commands, ['bridge check', 'bridge sent']);
});

test('onboard receiver stays local for ordinary messages and when SOS is disabled', async () => {
  const { io, commands, writes, confirmations } = mock();
  await forward(options([...args, '--onboard-gps']), io, tx(fix.sos));
  await forward(onboard, io, tx('SOS fake'));
  await forward(onboard, io, tx('Hi'));
  assert.deepEqual(commands, ['bridge fail', 'bridge fail', 'bridge check', 'bridge sent']);
  assert.deepEqual(confirmations, [false]);
  assert.deepEqual(writes, [outgoing('meshtastic', 'Hi', now / 1000)]);
});

test('onboard SOS rejects a lost, invalid, stale or moved fix before or after consent', async () => {
  const changed = sentence('GNGGA,123519,4807.039,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,');
  const stale = sentence('GNGGA,123449,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,');
  for (const bad of ['BRIDGE EMPTY', 'BRIDGE ERROR', 'BRIDGE FIX ' + gga.slice(0, -2) + '00',
    'BRIDGE FIX ' + changed, 'BRIDGE FIX ' + stale]) {
    for (const after of [false, true]) {
      const { io, commands, writes, confirmations } = mock();
      const replies = after ? ['BRIDGE FIX ' + gga, bad] : [bad];
      io.command = async line => {
        commands.push(line);
        return line === 'bridge fix' ? replies.shift()! : 'BRIDGE OK';
      };
      io.gps = () => { throw Error('External receiver must not be used'); };
      await forward(onboard, io, tx(fix.sos), fix);
      assert.deepEqual(commands, after ? ['bridge fix', 'bridge fix', 'bridge fail'] : ['bridge fix', 'bridge fail']);
      assert.deepEqual(confirmations, after ? [true] : []);
      assert.deepEqual(writes, []);
    }
  }
});

test('onboard SOS rechecks authorization and keeps the original deadline', async () => {
  const next = sentence('GNGGA,123520,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,');
  for (const expired of [true, false]) {
    const { io, commands, writes } = mock();
    io.confirm = async () => { io.now = () => now + 1000; return true; };
    io.command = async line => {
      commands.push(line);
      if (line === 'bridge fix') return 'BRIDGE FIX ' + (commands.length === 1 ? gga : next);
      if (line === 'bridge check') {
        if (!expired) return 'BRIDGE ERROR';
        io.now = () => fix.until;
      }
      return 'BRIDGE OK';
    };
    await forward(onboard, io, tx(fix.sos));
    assert.deepEqual(commands, ['bridge fix', 'bridge fix', 'bridge check', 'bridge fail']);
    assert.deepEqual(writes, []);
  }
});

test('refused onboard setup closes only the new board session before radio startup', async () => {
  const { io, commands, writes } = mock();
  io.command = async line => { commands.push(line); return line === 'bridge onboard' ? 'BRIDGE ERROR' : 'BRIDGE OK'; };
  await assert.rejects(session(onboard, io), /Board rejected/);
  assert.deepEqual(commands, ['bridge 2', 'bridge onboard', 'bridge off']);
  assert.deepEqual(writes, []);
});

test('onboard GPS starts explicitly and only reads GGA during a one-shot SOS workflow', async () => {
  for (const baud of ['38400', '9600']) {
    const { io, commands, writes, confirmations } = mock();
    io.command = async line => {
      commands.push(line);
      if (line === 'bridge poll') return tx(fix.sos);
      return line === 'bridge fix' ? 'BRIDGE FIX ' + gga : 'BRIDGE OK';
    };
    io.gps = () => { throw Error('External receiver must not be used'); };
    io.running = () => !commands.includes('bridge sent') && !commands.includes('bridge fail');
    io.read = () => {
      const response = Buffer.from(writes[0]);
      response[4] = 56;
      return response;
    };
    await session(options([...args, '--onboard-gps', '--gps-baud', baud, '--allow-sos']), io);
    assert.deepEqual(commands, ['bridge 2', baud === '9600' ? 'bridge onboard 9600' : 'bridge onboard',
      'bridge poll', 'bridge fix', 'bridge fix', 'bridge check', 'bridge sent', 'bridge off']);
    assert.deepEqual(confirmations, [true]);
    assert.deepEqual(writes.slice(1), [outgoing('meshtastic', fix.sos, now / 1000), hex('94c30002 2001')]);
  }
});

test('refused start leaves an existing session untouched', async () => {
  const { io, commands, writes } = mock();
  io.command = async line => { commands.push(line); return 'BRIDGE ERROR'; };
  await assert.rejects(session(config, io), /Board rejected/);
  assert.deepEqual(commands, ['bridge 2']);
  assert.deepEqual(writes, []);
});

test('mock bridge handshake, queued DM ignored, RX text, one confirmed TX and shutdown', async () => {
  const { io, commands, writes, confirmations } = mock();
  const inputs = ['3e0100 05', '3e0100 0d 3e0100 07 3e0a00 08 00ff00 00000000 4869 3e0100 0a'];
  io.read = () => hex(inputs.shift()!);
  io.running = () => !commands.includes('bridge sent');
  io.command = async line => { commands.push(line); return line === 'bridge poll' ? tx('Hi') : 'BRIDGE OK'; };
  await session(mc, io);
  assert.equal(commands[0], 'bridge 3');
  assert.ok(commands.includes('bridge rx 4869'));
  assert.deepEqual(commands.slice(-2), ['bridge sent', 'bridge off']);
  assert.deepEqual(confirmations, [false]);
  assert.deepEqual(writes.slice(0, 5), [hex('3c0c00 0100000000000000 54617363'), hex('3c0200 1603'),
    hex('3c0100 0a'), hex('3c0100 0a'), hex('3c0100 0a')]);
  assert.deepEqual(writes.slice(5), [outgoing('meshcore', 'Hi', now / 1000)]);
});

for (const expired of [false, true]) test('mock serial CLI with GNSS, Meshtastic and ' +
  (expired ? 'expired SOS consent' : 'timely SOS consent'), async () => {
  const { io, commands, writes, confirmations } = mock();
  const replies: Buffer[] = [];
  io.command = boardProtocol({
    write(packet) {
      const line = packet.toString();
      assert.match(line, /^bridge [^\r\n]+\n$/);
      commands.push(line.trimEnd());
      const reply = line === 'bridge poll\n' ? tx(fix.sos) : 'BRIDGE OK';
      replies.push(Buffer.from('boot noise\r\n' + reply + '\r\n'));
    },
    read: () => Buffer.from(replies.shift()!),
  });
  io.running = () => !commands.includes('bridge sent') && !commands.includes('bridge fail');
  io.gps = () => ['other', gga];
  if (expired) io.confirm = async (_text, emergency) => {
    confirmations.push(emergency);
    io.now = () => now + 30000;
    return true;
  };
  io.read = () => {
    const response = Buffer.from(writes[0]);
    assert.equal(response[4], 24);
    response[4] = 56;
    return response;
  };
  await session(sos, io);
  const outcome = expired ? ['bridge fail'] : ['bridge check', 'bridge sent'];
  assert.deepEqual(commands, ['bridge 2', 'bridge gps ' + gga, 'bridge poll', ...outcome, 'bridge off']);
  assert.deepEqual(confirmations, [true]);
  const packets = expired ? [] : [outgoing('meshtastic', fix.sos, now / 1000)];
  assert.deepEqual(writes.slice(1), [...packets, hex('94c30002 2001')]);
});
