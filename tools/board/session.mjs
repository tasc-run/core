// SPDX-License-Identifier: MPL-2.0
import { createHash, randomBytes } from 'node:crypto';

// Keep a single UART request in flight. Never include a response or input in
// diagnostics. Even ordinary shell reports can contain private records.
function pm(io, command, secret) {
  const request = Buffer.concat([Buffer.from('pm ' + command), secret ?? Buffer.alloc(0)]);
  try { io.send(request); } finally { request.fill(0); }
  let ok = 0, rejected = false;
  io.until('PM END', line => {
    if (line === 'PM OK') ok++;
    if (line.startsWith('PM ERROR')) rejected = true;
  });
  if (rejected || ok !== 1) throw Error('Manager did not confirm operation');
}

function radioStatus(io) {
  // While mounted this process owns the USB console. Accept only the fixed
  // result vocabulary and require a complete, delimited response.
  io.send(Buffer.from('board radio'));
  io.send(Buffer.from('feature storage.protected'));
  const replies = [];
  io.until('FEATURE storage.protected enabled', line => {
    if (line.startsWith('BOARD ')) replies.push(line);
  });
  if (replies.length !== 1 || !/^BOARD radio=(ready|busy|unmounted|io|invalid|cleanup)$/.test(replies[0]))
    throw Error('Invalid radio diagnostic');
  io.notice('Radio status only. ' + replies[0].slice(12) + '. No RF test.');
  if (replies[0].endsWith('cleanup')) throw Error('Check radio bus before reuse');
}

function eject(io) {
  // A separately opened terminal must not accept a stale PM acknowledgement.
  io.send(Buffer.from('feature storage.protected'));
  io.until('FEATURE storage.protected enabled');
  pm(io, 'cart eject');
  io.notice('Firmware confirmed cartridge ejection.');
}

export async function session(io, mode, access) {
  if (mode === '--eject') return eject(io);
  io.notice('Waiting for the protected USB console.');
  const challenge = randomBytes(8).toString('hex');
  io.send(Buffer.from('?' + challenge));
  io.until((mode === '--create' ? 'SECURE CREATE ' : 'SECURE UNLOCK ') + challenge);
  const device = await io.readCode('Device');
  const fingerprint = createHash('sha256').update(device).digest();
  const wire = Buffer.alloc(128);
  try {
    device.copy(wire);
    wire.write(randomBytes(32).toString('hex'), 64, 'ascii');
    io.send(wire);
  } finally {
    device.fill(0);
    wire.fill(0);
  }
  io.until('SECURE READY');
  let active;
  const bundled = new Set();
  io.until('System ready.', line => {
    const pkg = /^PACKAGE (notes-rust|notes-go) /.exec(line);
    if (pkg) active = pkg[1];
    const installed = /^INSTALLED (notes-rust|notes-go) [1-9]\d* read(?:,write)? bundled /.exec(line);
    if (installed) bundled.add(installed[1]);
  });
  io.notice('Protected device booted.');
  if (!access) return;
  if (!bundled.size) throw Error('Bundled Notes required');
  if (!bundled.has(active)) pm(io, 'launch ' + bundled.values().next().value);

  const cartridge = await io.readCode('Cartridge');
  try {
    if (createHash('sha256').update(cartridge).digest().equals(fingerprint)) throw Error('Separate code required');
    // Protected apps, Notes, organizer and both databases. Only bit 3 changes.
    pm(io, 'cart begin ' + (access === '--cart-rw' ? 119 : 127));
    pm(io, 'cart unlock ', cartridge);
  } finally {
    cartridge.fill(0);
    fingerprint.fill(0);
  }
  pm(io, 'cart mount');
  try {
    io.notice(access === '--cart-rw' ? 'Cartridge mounted read/write.' : 'Cartridge mounted read-only.');
    await io.waitEject(() => radioStatus(io));
  } finally {
    eject(io);
  }
}
