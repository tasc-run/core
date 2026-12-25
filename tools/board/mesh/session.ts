// SPDX-License-Identifier: MPL-2.0
import { companion, outgoing, printable, type Protocol } from './codec.ts';
import { randomInt } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

type Fix = { sentence: string; sos: string; until: number };
function coordinate(value: string, side: string, latitude: boolean) {
  const size = latitude ? 2 : 3;
  if (!(latitude ? /^[NS]$/ : /^[EW]$/).test(side) ||
      !(latitude ? /^\d{4}\.\d{1,7}$/ : /^\d{5}\.\d{1,7}$/).test(value)) return;
  const degrees = Number(value.slice(0, size));
  const [whole, fraction = ''] = value.slice(size).split('.');
  const minutes = Number(whole + fraction.padEnd(7, '0'));
  const max = latitude ? 90 : 180;
  if (minutes >= 600_000_000 || degrees > max || (degrees === max && minutes)) return;
  const micro = degrees * 1_000_000 + Math.floor((minutes + 300) / 600);
  return (micro && /[SW]/.test(side) ? '-' : '') + Math.floor(micro / 1e6) + '.' +
    String(micro % 1e6).padStart(6, '0');
}

// A GGA sentence has UTC time but no date. Compare across midnight as well.
// Only autonomous and differential fixes from a trusted wired receiver.
export function parseFix(sentence: string, now: number): Fix | undefined {
  if (sentence.length > 82 || !/^\$G[PN]GGA,[ -~]+\*[a-fA-F0-9]{2}$/.test(sentence)) return;
  const body = sentence.slice(1, -3);
  let checksum = 0;
  for (const byte of Buffer.from(body)) checksum ^= byte;
  if (checksum !== parseInt(sentence.slice(-2), 16)) return;
  const fields = body.split(',');
  const [, utc, lat, ns, lon, ew, quality] = fields;
  if (fields.length !== 15 || !/^[12]$/.test(quality) ||
      !/^(?:[01]\d|2[0-3])[0-5]\d[0-5]\d(?:\.\d{1,3})?$/.test(utc)) return;
  const time = (+utc.slice(0, 2) * 3600 + +utc.slice(2, 4) * 60) * 1000 + Math.round(+utc.slice(4) * 1000);
  const age = (now - time + 86400000) % 86400000;
  if (age >= 30000) return;
  const a = coordinate(lat, ns, true), b = coordinate(lon, ew, false);
  if (!a || !b) return;
  return { sentence, sos: 'SOS ' + a + ' ' + b, until: now + 30000 - age };
}

export type Config = { protocol: Protocol; allowSOS: boolean; gps?: string; onboard?: boolean; baud?: string };
type IO = {
  command: (line: string) => Promise<string>;
  control?: () => Promise<void>;
  read: () => Buffer;
  write: (packet: Buffer) => void;
  gps?: () => string[];
  confirm: (text: string, emergency: boolean, until: number) => Promise<boolean>;
  running: () => boolean;
  now: () => number;
};

async function onboardFix(io: IO) {
  const reply = await io.command('bridge fix');
  if (reply.startsWith('BRIDGE FIX ')) return parseFix(reply.slice(11), io.now());
}

export async function forward(config: Config, io: IO, reply: string, fix?: Fix) {
  if (reply === 'BRIDGE EMPTY') return;
  if (!reply.startsWith('BRIDGE TX ')) throw Error('Unexpected poll response');
  let sent = false;
  try {
    if (!/^BRIDGE TX (?:[0-9a-fA-F]{2}){1,48}$/.test(reply)) return;
    const text = Buffer.from(reply.slice(10), 'hex').toString('latin1');
    if (!printable(text)) return;
    const emergency = text.startsWith('SOS ');
    const start = io.now();
    let until = start + 25000;
    if (emergency) {
      if (!config.allowSOS || !io.running() || !/^SOS -?\d{1,2}\.\d{6} -?\d{1,3}\.\d{6}$/.test(text)) return;
      if (config.onboard) fix = await onboardFix(io);
      else if (!config.gps || !io.gps) return;
      if (!fix || text !== fix.sos || io.now() >= fix.until) return;
      until = fix.until;
    } else {
      const normalized = text.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (/S[O0]S|MAYDAY|DISTRESS|EMERGENCY|SIMULAT|GNSS|GPS|GGA/.test(normalized) ||
          /[+-]?\d+\.\d+\s*[,; /]+\s*[+-]?\d+\.\d+/.test(text)) return;
    }
    if (!io.running() || !await io.confirm(text, emergency, until)) return;
    if (!io.running() || io.now() >= until) return;
    // A receiver may lose its fix or move during the operator prompt.
    if (emergency && config.onboard) {
      const current = await onboardFix(io);
      if (!current || current.sos !== text) return;
      until = Math.min(until, current.until);
    } else if (emergency) {
      for (const sentence of io.gps?.() ?? []) {
        if (!/^\$G[PN]GGA,/.test(sentence)) continue;
        const latest = parseFix(sentence, io.now());
        if (!latest || latest.sos !== text) {
          await io.command('bridge lost');
          return;
        }
      }
    }
    if (!io.running() || io.now() >= until || await io.command('bridge check') !== 'BRIDGE OK') return;
    const now = io.now();
    if (!io.running() || now < start || now >= until) return;
    io.write(outgoing(config.protocol, text, Math.floor(now / 1000)));
    sent = true;
  } finally {
    // Dequeued TX must never be resubmitted, even on a lost acknowledgement.
    if (await io.command(sent ? 'bridge sent' : 'bridge fail') !== 'BRIDGE OK') throw Error('Result rejected');
  }
}

export async function session(config: Config, io: IO) {
  if (config.onboard && (config.gps !== undefined || !['38400', '9600'].includes(config.baud ?? '38400')))
    throw Error('Invalid onboard receiver configuration');
  const radio = companion(config.protocol, randomInt(1, 0x7fffffff), io.write);
  async function expect(command: string) {
    if (await io.command(command) !== 'BRIDGE OK') throw Error('Board rejected command');
  }
  let fix: Fix | undefined;
  let started = false;
  // A refused start may mean that another session owns the board.
  await expect(config.protocol === 'meshtastic' ? 'bridge 2' : 'bridge 3');
  try {
    if (config.onboard) await expect(config.baud === '9600' ? 'bridge onboard 9600' : 'bridge onboard');
    started = true;
    radio.start();
    let heartbeat = io.now(), poll = 0;
    while (io.running()) {
      const now = io.now();
      if (!radio.ready && now - heartbeat > 30000) throw Error('Radio handshake timed out');
      for (const text of radio.read(io.read())) {
        await expect('bridge rx ' + Buffer.from(text).toString('hex'));
      }
      if (!radio.ready) { await sleep(20); continue; }
      if (now - heartbeat >= 15000) { radio.heartbeat(); heartbeat = now; }
      for (const sentence of config.gps ? io.gps?.() ?? [] : []) {
        if (!/^\$G[PN]GGA,/.test(sentence)) continue;
        fix = parseFix(sentence, io.now());
        await expect(fix ? 'bridge gps ' + fix.sentence : 'bridge lost');
      }
      // One UART owner. App commands finish before polling or asking for TX consent.
      if (io.running()) await io.control?.();
      if (io.running() && now >= poll) {
        await forward(config, io, await io.command('bridge poll'), fix);
        poll = now + 500;
      }
      await sleep(20);
    }
  } finally {
    try { await expect('bridge off'); } finally { if (started) radio.close(); }
  }
}
