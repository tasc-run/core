// SPDX-License-Identifier: MPL-2.0
// Local QEMU only. Two independent disposable devices, connected solely by
// relaying debug frames in this process. No serial bridge or external radio.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect, runDevice } from './console.mjs';
import { buildImage, cores } from './flash.mjs';

assert.equal(process.env.TASC_FROZEN, '1');
const layouts = await Promise.all(cores.map(core => buildImage(core)));
assert.deepEqual(layouts.map(l => l.core).sort(), ['rust', 'tinygo']);
const hashes = () => layouts.flatMap(({ build }) =>
  ['qemu_flash.bin', 'tasc.bin', 'tasc.elf'].map(file =>
    createHash('sha256').update(readFileSync(join(build, file))).digest('hex')));
const before = hashes();

function check(frame, id, caption, value) {
  const event = frame.event;
  assert.equal(event?.id, id);
  assert.equal(event.access, 'read');
  assert.equal(event.error, false, id + ' event error, expected ' + caption + ', got ' + JSON.stringify(event.ui));
  assert.equal(frame.pixels.length, 19200);
  if (caption !== undefined) assert.equal(event.ui.caption, caption, JSON.stringify(event.ui));
  if (value !== undefined) assert.equal(event.ui.value, value, JSON.stringify(event.ui));
  return event.ui;
}

async function install(device, id, revision = 1) {
  const path = '/examples/' + id + '/dist/' + id + (revision === 2 ? '-go' : '') + '.tasc';
  const bytes = readFileSync(path);
  const pkg = inspect(bytes);
  assert.equal(pkg.id, id);
  assert.equal(pkg.revision, revision);
  assert.deepEqual(pkg.requested, ['read']);
  const frame = await device.manage(revision === 1 ? 'install' : 'update', bytes, pkg.digest);
  assert.equal(frame.apps.find(a => a.id === id)?.revision, revision);
  return check(frame, id);
}

const key = (device, id, action, caption, value) =>
  device.snapshot('key-' + action.charCodeAt(0)).then(frame => check(frame, id, caption, value));

// Use the unchanged display preferences as a UART delimiter. This reads the
// actual TX bytes before relaying them and cannot consume the next response.
async function debug(device, command, expected = 'DEBUG OK') {
  device.send('debug ' + command);
  device.send('prefs');
  const lines = await device.until(device.prefsMarker);
  const replies = lines.filter(line => line.startsWith('DEBUG '));
  assert.deepEqual(replies, [expected], command + ' returned ' + replies.join(', '));
  return replies[0];
}

// A synthetic GGA sentence exercises the physical-input boundary inside
// disposable QEMU only. No companion process or serial port is opened here.
async function bridgeProof(device, protocol) {
  async function bridge(command, expected = 'BRIDGE OK') {
    device.send('bridge ' + command);
    device.send('prefs');
    const replies = (await device.until(device.prefsMarker)).filter(line => line.startsWith('BRIDGE '));
    assert.deepEqual(replies, [expected]);
  }
  await debug(device, 'off');
  await bridge(protocol);
  await debug(device, 'on', 'DEBUG ERROR');
  await bridge('gps $GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47');
  check(await device.manage('launch', 'find-me'), 'find-me');
  const title = protocol === '2' ? 'Meshtastic CH0' : 'MeshCore CH0';
  await key(device, 'find-me', protocol === '2' ? 'M' : 'C', title, 'Arm to review');
  await key(device, 'find-me', 'K', 'Send SOS? 48.117300', '11.516667');
  await key(device, 'find-me', 'S', title, 'Queued');
  await bridge('poll', 'BRIDGE TX ' + Buffer.from('SOS 48.117300 11.516667').toString('hex'));
  await bridge('poll', 'BRIDGE EMPTY');
  await bridge('check');
  await bridge('lost');
  await bridge('check', 'BRIDGE ERROR');
  await bridge('fail');
  await key(device, 'find-me', 'K', title, 'No fix');
  await bridge('gps $GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47');
  await key(device, 'find-me', 'K', 'Send SOS? 48.117300', '11.516667');
  await key(device, 'find-me', 'S', title, 'Queued');
  await bridge('lost');
  await bridge('poll', 'BRIDGE EMPTY');
  await key(device, 'find-me', 'R', title, 'Failed');
  await bridge('off');
  await debug(device, 'status', 'DEBUG source=off gps=0 radio=off');
  console.log(device.core + ' serial GNSS sample, one-shot polling and loss before consent OK');
}

function nmea(body) {
  const check = Buffer.from(body).reduce((a, b) => a ^ b, 0).toString(16).padStart(2, '0');
  return 'nmea $' + body + '*' + check;
}

async function prepare(device) {
  const frame = await device.snapshot('frame');
  assert.ok(frame.device.enabled.includes('storage.protected'));
  assert.ok(frame.display.saved);
  device.prefsMarker = 'DISPLAY ' + frame.display.size + ' ' + frame.display.theme + ' OK';
  for (const command of ['gps on', 'radio', 'status']) {
    device.send('board ' + command);
    device.send('prefs');
    const replies = (await device.until(device.prefsMarker)).filter(line => line.startsWith('BOARD '));
    assert.deepEqual(replies, [command === 'status' ? 'BOARD gps=off utc=none' : 'BOARD ERROR']);
  }
  await debug(device, 'on');
  for (const rev of [1, 2]) {
    await device.snapshot('gps-off');
    const initial = await install(device, 'trail', rev);
    assert.equal(initial.value, 'GPS off');
    await device.snapshot('gps-rome');
    await debug(device, 'status', 'DEBUG source=sim gps=2 radio=virtual');
    await key(device, 'trail', 'R', 'Simulated latitude', '41.902800');
    await key(device, 'trail', 'O', 'Simulated longitude', '12.496400');
    await debug(device, nmea('GNGGA,123519.00,4154.1680,N,01229.7840,E,1,08,0.9,1,M,1,M,,'));
    await debug(device, nmea('GNRMC,123519.00,A,4154.1680,N,01229.7840,E,0.0,0.0,261226,,,A'));
    await key(device, 'trail', 'L', 'Simulated latitude', '41.902800');
    const { calendar } = await device.snapshot('frame');
    assert.equal(calendar.gps, true);
    assert.equal(calendar.now, Date.UTC(2026, 11, 26, 12, 35) / 60000);
    assert.equal(calendar.offset, 60);
    await debug(device, 'nmea $GPGGA,invalid*00', 'DEBUG ERROR');
    await key(device, 'trail', 'R', 'Location', 'Searching');
    assert.equal((await device.snapshot('frame')).calendar.gps, false);
    await key(device, 'trail', 'O', 'Location', 'Searching');
    await device.snapshot('gps-london');
    await key(device, 'trail', 'R', 'Simulated longitude', '-0.127800');
    await device.snapshot('gps-off');
    await key(device, 'trail', 'L', 'Location', 'GPS off');
  }
  await install(device, 'find-me');
  await install(device, 'mesh');
  console.log(device.core + ' Trail v1/v2, GGA/RMC time and Rome zone, corrupt fix and board isolation OK');
}

async function relay(sender, peer, network, message) {
  const service = network === 'M' ? 2 : 3;
  const other = 5 - service;
  await debug(sender, other + ' poll', 'DEBUG EMPTY');
  const reply = await debug(sender, service + ' poll', 'DEBUG TX ' + Buffer.from(message).toString('hex'));
  await debug(sender, service + ' poll', 'DEBUG EMPTY');
  await debug(peer, service + ' rx ' + reply.slice('DEBUG TX '.length));
  const parts = Math.ceil(message.length / 16);
  const receive = (action, i) => key(peer, 'mesh', action,
    network + ' / Sim / RX ' + (i + 1) + '/' + parts, message.slice(16 * i, 16 * i + 16));
  await receive('R', 0);
  for (let i = 1; i < parts; i++) await receive('R', i);
  if (parts > 1) await receive('R', 0);
  await debug(sender, service + ' ack');
}

async function exchange(sender, peer, network, text) {
  await key(peer, 'mesh', network);
  await key(sender, 'mesh', network);
  await key(sender, 'mesh', 'N', 'Msg / OK review', '_');
  check(await sender.snapshot('paste', text), 'mesh', undefined, text);
  await key(sender, 'mesh', 'K', network + ' / Send? S or Esc', text);
  await debug(sender, (network === 'M' ? 2 : 3) + ' poll', 'DEBUG EMPTY');
  await key(sender, 'mesh', 'S', network + ' / Queued', text);
  await relay(sender, peer, network, text);
  await key(sender, 'mesh', 'S', network + ' / Virtual peer');
}

async function testBeacon(sender, peer, network) {
  const service = network === 'M' ? 2 : 3;
  const title = network === 'M' ? 'TEST Meshtastic' : 'TEST MeshCore';
  await key(peer, 'mesh', network);
  await sender.snapshot('gps-rome');
  check(await sender.manage('launch', 'find-me'), 'find-me');
  const press = (action, caption, value) => key(sender, 'find-me', action, caption, value);
  await press(network, title, 'Arm to review');
  await press('L', 'TEST latitude', '41.902800');
  await press('O', 'TEST longitude', '12.496400');
  await press('S', title, 'Arm first');
  await press('K', 'TEST SOS? 41.902800', '12.496400');
  await press('X', title, 'Cancelled');
  await debug(sender, service + ' poll', 'DEBUG EMPTY');
  await press('K', 'TEST SOS? 41.902800', '12.496400');
  await sender.snapshot('gps-london');
  await press('S', title, 'Fix changed');
  await debug(sender, service + ' poll', 'DEBUG EMPTY');
  await sender.snapshot('gps-rome');
  await press('K', 'TEST SOS? 41.902800', '12.496400');
  await press('S', title, 'Queued');
  await relay(sender, peer, network, 'TEST SOS 41.902800 12.496400');
  await press('R', title, 'Virtual peer');
  check(await sender.manage('launch', 'mesh'), 'mesh');
}

const folder = mkdtempSync(join(tmpdir(), 'tasc-field-'));
async function boot(layout, run) {
  const path = join(folder, layout.core + '.bin');
  const secret = randomBytes(32);
  try {
    await runDevice(layout, path, run, secret);
    const flash = readFileSync(path);
    assert.ok(flash.subarray(0x10000, 0x110000).equals(layout.image.subarray(0x10000, 0x110000)));
  } finally { secret.fill(0); }
}

try {
  await boot(layouts[0], a => boot(layouts[1], async b => {
    await prepare(a);
    await prepare(b);
    for (const network of ['M', 'C']) {
      await testBeacon(a, b, network);
      await testBeacon(b, a, network);
    }
    console.log('Find Me cancellation, changed fix and segmented TEST SOS on both networks OK');
    for (const rev of [1, 2]) {
      if (rev === 2) {
        await install(a, 'mesh', rev);
        await install(b, 'mesh', rev);
      }
      for (const network of ['M', 'C']) {
        await exchange(a, b, network, network + ' hello ' + rev);
        await exchange(b, a, network, network + ' reply ' + rev);
      }
      console.log('Mesh v' + rev + ' both directions on both virtual networks OK');
    }
    await bridgeProof(a, '2');
    await bridgeProof(b, '3');
  }));
  assert.deepEqual(hashes(), before);
  console.log('Rust and TinyGo protected QEMU flash, firmware and ELF unchanged');
} finally { rmSync(folder, { recursive: true, force: true }); }
