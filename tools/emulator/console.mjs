// SPDX-License-Identifier: MPL-2.0
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { prepareFlash, qemuCommand } from './flash.mjs';
// In the firmware container the two read-only checkouts are separate mounts.
const { parsePackage, maxPackageBytes } = await import(new URL(
  import.meta.dirname === '/emulator' ? '/project/apps/package.ts' : '../../firmware/apps/package.ts', import.meta.url));
export { maxPackageBytes };
const { board, describeDisplay, featureMask, features, namesFor } = await import(new URL(
  import.meta.dirname === '/emulator' ? '/project/drivers/device.ts' : '../../firmware/drivers/device.ts', import.meta.url));

export const panel = describeDisplay(board);

// Include the command, hexadecimal expansion and LF in a single 128-byte
// UART FIFO, then wait for the firmware acknowledgement before the next block.
export async function sendBlocks(device, command, bytes) {
  const size = 56;
  for (let offset = 0; offset < bytes.length; offset += size)
    await device.pm(command + ' ' + bytes.subarray(offset, offset + size).toString('hex'));
}

export function deviceReport(lines) {
  const found = lines.filter(line => line.startsWith('DEVICE '));
  const match = /^DEVICE (\d+) ([a-z0-9-]+) ([a-f0-9]{8}) ([a-f0-9]{8}) (.+)$/.exec(found[0]);
  if (!match || found.length !== 1 || Number(match[1]) !== board.version ||
      match[2] !== board.id || match[5] !== board.model) throw Error('Invalid device profile');
  const supported = parseInt(match[3], 16), enabled = parseInt(match[4], 16);
  if (supported !== featureMask(board.supported) || (enabled & ~supported)) throw Error('Invalid device features');
  return { id: match[2], model: match[5], supported: namesFor(supported), enabled: namesFor(enabled) };
}

function rejected(reason) {
  return Object.assign(new Error(reason), { code: 'APP_MANAGER' });
}

export function inspect(bytes) {
  try {
    const { manifest: { id, revision, permissions, abi }, required, optional, digest } = parsePackage(bytes);
    return { id, revision, requested: permissions.map(p => p.split('.')[1]), ...(abi === 'tasc.events.v1' ? { events: true } : {}), digest, bytes: bytes.length,
      requires: namesFor(required), optional: namesFor(optional) };
  } catch {
    throw rejected('Invalid .tasc package. Check the file, digest and app ABI.');
  }
}

// Open also advances the selected preference when Settings is on screen.
export const displayWrites = new Set(['older', 'newer', 'recall', 'erase-history', 'copy', 'paste', 'open', 'left', 'right', 'saver-toggle', 'sensors-toggle', 'sleep', 'wake', 'text-prev', 'text-next', 'theme-prev', 'theme-next']);
for (const key of ['org-left', 'org-right', 'organizer', 'notifications', 'preferences', 'tasks', 'alarms', 'cal-new', 'cal-edit', 'cal-del', 'cal-next', 'cal-prev', 'cal-cancel',
  'cal-bk', 'cal-inc', 'cal-dec', 'cal-ack', 'cal-ok', 'cal-type', 'clk-up', 'clk-down',
  'clk-date', 'clk-time', 'clk-source', 'clk-plus', 'clk-minus', 'clk-bk', 'clk-save',
  'clk-cancel', 'clk-type', 'debug-on', 'debug-off', 'gps-rome', 'gps-london', 'gps-tokyo', 'gps-off', 'gps-unknown']) displayWrites.add(key);
for (let key = 33; key <= 126; key++) displayWrites.add('key-' + key);
export const commands = new Set([
  'home', 'up', 'down', 'back', 'splash', 'status', 'reboot', 'frame', 'notes', 'calendar', 'clock', 'settings', 'device', 'power', ...displayWrites, 'timer', 'reset', 'event-write', 'event-read',
]);
export const limit = 512;

// Hex-encoded app output is still private. Parse it for the live UI only.
export function serialDiagnostic(line) {
  return !/^(?:FIND |find-route |LINK |FINDER |link-|CART |AGENDA |cal-type |clk-type |NOTE |CLIP |WIDGET |BRIDGE (?:TX|FIX) |bridge |DEBUG TX |debug |paste-|[0-9a-f]{60}$|PM OK$)/.test(line);
}

export const linkCommands = new Set(['request', 'scan', 'ring', 'away', 'return', 'safety']
  .flatMap(action => [1, 2].map(phone => 'link-' + action + '-' + phone)));
for (const command of [...linkCommands, 'finder', 'find-first', 'find-second', 'find-mesh']) {
  commands.add(command);
  displayWrites.add(command);
}

export function finderReport(lines) {
  const values = lines.filter(line => line.startsWith('FINDER '));
  const result = lines.filter(line => line.startsWith('LINK '));
  const match = /^FINDER (\d{1,3}) ([01])(?: ([01]))?$/.exec(values[0]);
  const state = Number(match?.[1]), phase = state & 15, owner = (state >> 4) & 3, flags = state >> 6;
  const valid = state < 2 || (owner > 0 && owner < 3 &&
    ((phase === 3 && [0, 2, 3].includes(flags)) || (phase === 5 && flags <= 1) ||
      ([2, 4, 6].includes(phase) && flags === 0)));
  const mesh = match?.[3] === '1';
  if (!match || !valid || (mesh && (match[2] !== '0' || phase < 3 || phase > 5)) || values.length !== 1 || result.length > 1 ||
      (result.length && !/^LINK (pending|found|ringing|away|nearby|alert|unavailable)$/.test(result[0])))
    throw Error('Invalid finder report');
  return { state: +match[1], mesh, blocked: match[2] === '1', result: result[0]?.slice(5) };
}

const pages = ['Splash', 'Home', 'Status', 'About', 'Notes', 'Settings', 'Timer', 'Device', 'Power', 'Sleep', 'Calendar', 'Clock', 'Finder'];
export function runtimeReport(lines) {
  const reports = lines.filter(line => line.startsWith('RUNTIME '));
  const fields = /^RUNTIME ([0-9]|10|11|12) ([0-6]) (\d{1,2}) ([0-9a-f]{8}) (OK|ERROR)$/.exec(reports[0]);
  if (reports.length !== 1 || !fields || +fields[3] > 63 ||
      (+fields[2] === 6 && fields[1] !== '5') || (fields[1] === '12' && +fields[2] > 1) ||
      (parseInt(fields[4], 16) & ~featureMask(board.supported))) throw Error('Invalid runtime report');
  return { page: pages[fields[1]], selection: +fields[2], power: +fields[3], ready: parseInt(fields[4], 16),
    saved: fields[5] === 'OK' };
}

export function calendarReport(line) {
  const match = /^AGENDA (\d{1,2}) (\d{1,2}) ([0-5]) (\d{1,2}) (\d{1,8}) (-?\d{1,3}) ([01]) ([0-4]) ([01]) ([01]) ([01])$/.exec(line);
  if (!match) throw Error('Invalid calendar status');
  const [count, slot, mode, due, now, offset, manual, field, editingManual, gps, error] = match.slice(1).map(Number);
  if (count > 32 || slot > 32 || due > 32 || offset < -720 || offset > 840) throw Error('Invalid calendar range');
  return { count, slot, mode, due, now, offset, manual: !!manual, field, editingManual: !!editingManual, gps: !!gps, error: !!error };
}

export function widgetReport(line) {
  const match = /^WIDGET ([a-z][a-z0-9-]{0,31}) (\d{1,2}) ([1-4]) (read|write) ([0-9a-f]{2,40}) ([0-9a-f]{2,30}) ([-0-9a-f]{1,32}) ([-0-9a-f]{1,40})$/.exec(line);
  if (!match) throw Error('Invalid component frame');
  const [, id, index, width, access] = match;
  const [actions, title, value, caption] = match.slice(5).map(hex => {
    if (hex === '-') return '';
    if (!/^(?:[0-9a-f]{2})+$/.test(hex)) throw Error('Invalid widget data');
    const text = Buffer.from(hex, 'hex').toString('latin1');
    if (/[^ -~]/.test(text)) throw Error('Invalid widget text');
    return text;
  });
  const focus = +index, columns = +width;
  if (focus >= actions.length || actions.length % columns || actions.length > columns * 5 ||
      actions.includes(' ') || new Set(actions).size !== actions.length) throw Error('Invalid widget grid');
  return { id, access, ui: { title, value, caption, focus, columns, actions } };
}

export function displayReport(lines) {
  const reports = lines.filter(line => line.startsWith('DISPLAY '));
  const fields = /^DISPLAY (12|14|15|17) (system|light|dark) (OK|ERROR)$/.exec(reports[0]);
  if (reports.length !== 1 || !fields) throw new Error('Invalid display report');
  return { size: Number(fields[1]), theme: fields[2], saved: fields[3] === 'OK' };
}

export function previewCommand(value) {
  const { text, start, end, size = 15 } = value ?? {};
  const validSize = [12, 14, 15, 17].includes(size);
  if (validSize && value?.size === size && Object.keys(value).length === 1) return 'ui ' + size;
  const bytes = typeof text === 'string' && text.length <= limit && text.isWellFormed() ? Buffer.from(text) : null;
  if (!validSize || !bytes || bytes.length > limit || /[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(text)
      || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || end > bytes.length
      || (bytes[start] & 0xc0) === 0x80 || (bytes[end] & 0xc0) === 0x80) {
    throw Object.assign(new Error('Invalid UI preview'), { code: 'INVALID_PREVIEW' });
  }
  return 'ui ' + size + ' ' + start + ' ' + end + ' ' + (bytes.toString('hex') || '-');
}

function appReport(lines) {
  const found = lines.findLast(line => line.startsWith('WASM '));
  if (!found && lines.includes('NO APP')) return null;
  const fields = /^WASM ([a-z][a-z0-9-]{0,31}) bytes=(\d+) reads=(\d+) writes=(\d+) checks=3$/.exec(found);
  if (!fields || !Number(fields[2]) || !Number(fields[3])) throw new Error('Missing WebAssembly report');
  return { app: fields[1], bytes: Number(fields[2]), reads: Number(fields[3]), writes: Number(fields[4]) };
}

function packageReport(lines, app) {
  const found = lines.findLast(line => line.startsWith('PACKAGE '));
  const fields = /^PACKAGE ([a-z][a-z0-9-]{0,31}) revision=([1-9]\d*) requested=(read(?:,write)?) access=(read|write)$/.exec(found);
  if (!fields || fields[1].replace(/^notes-(rust|go)$/, '$1') !== app || (fields[4] === 'write' && fields[3] === 'read')) {
    throw new Error('Invalid firmware package report');
  }
  return { id: fields[1], revision: Number(fields[2]), requested: fields[3].split(','), access: fields[4] };
}

function inventory(lines, pkg) {
  const apps = [];
  // An app switch on the Status page prints a command report and then the
  // refreshed page. Validate the inventory belonging to the final report.
  const header = lines.findLastIndex(line => line.startsWith('PACKAGE ') || line === 'NO APP');
  for (const line of lines.slice(header + 1).filter(line => line.startsWith('INSTALLED '))) {
    const fields = /^INSTALLED ([a-z][a-z0-9-]{0,31}) (0|[1-9]\d*) ((?:data-)?read(?:,write)?|invalid) (bundled|local) ([a-f0-9]{8}) ([a-f0-9]{8})$/.exec(line);
    if (!fields || apps.some(app => app.id === fields[1]) || apps.length >= 8) throw new Error('Invalid inventory');
    const [, id, revision, requested, source] = fields;
    const required = parseInt(fields[5], 16), optional = parseInt(fields[6], 16);
    if ((required & optional) || ((required | optional) & ~featureMask(features))) throw Error('Invalid package features');
    if ((revision === '0') !== (requested === 'invalid')) throw new Error('Invalid slot');
    apps.push({ id, revision: Number(revision), requested: requested === 'invalid' ? [] : requested.replace(/^data-/, '').split(','),
      ...(requested.startsWith('data-') ? { events: true } : {}),
      requires: namesFor(required), optional: namesFor(optional),
      active: id === pkg?.id, bundled: source === 'bundled' });
  }
  if (pkg && !apps.some(app => app.active && app.revision === pkg.revision &&
    app.requested.join(',') === pkg.requested.join(','))) throw new Error('Active app not in inventory');
  return apps;
}

// Ordinary UART lines must be shorter than 24 bytes. Validate a long
// Contacts edit as a whole before sending at most two eight-byte fragments.
export function contactChunks(ui, input) {
  if (input.length <= 8) return [input];
  const field = ui?.caption.match(/^(Name|Find|Phone)\b/)?.[1];
  const value = ui?.value === '_' ? '' : ui?.value;
  if (!field || value.length + input.length > 16 ||
      (field === 'Phone' && !/^\+?\d+$/.test(value + input))) {
    throw Object.assign(new Error('Invalid Contacts input'), {code: 'INVALID_PREVIEW'});
  }
  return [input.slice(0, 8), input.slice(8)];
}

class Console {
  #key;
  #challenge = false;
  #ready = false;

  get protected() { return !!this.#key; }

  constructor({ build, core }, path, key) {
    this.#key = key && Buffer.from(key);
    this.core = core;
    this.digest = createHash('sha256').update(readFileSync(join(build, 'tasc.elf'))).digest('hex').slice(0, 8);
    const [command, ...args] = qemuCommand(build, path);
    this.child = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'inherit'], detached: true,
    });
    this.closed = once(this.child, 'close');
    this.lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
    this.child.stdin.on('error', () => { this.failed = true; });
  }

  async close() {
    this.#key?.fill(0);
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    const stop = signal => {
      try { process.kill(-this.child.pid, signal); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    };
    stop('SIGTERM');
    const timer = setTimeout(() => stop('SIGKILL'), 4000);
    try { await this.closed; } finally { clearTimeout(timer); }
  }

  async until(marker, timeout = 15000) {
    const lines = [];
    // A timeout loses framing. Close the device instead of consuming a later
    // request's response as a successful write.
    const timer = setTimeout(() => { this.failed = true; void this.close(); }, timeout);
    try {
      while (!this.failed) {
        const { value: line, done } = await this.lines.next();
        if (done) break;
        if (line === 'SECURE CREATE' || line === 'SECURE UNLOCK') {
          if (!this.#key || this.#challenge || marker !== 'System ready.') throw Error('Unexpected protected boot');
          this.#challenge = true;
          // Private pipe to the local emulator. Neither secrets nor guest
          // commands belong in process arguments, environment or diagnostics.
          const material = Buffer.concat([this.#key, randomBytes(32)]);
          try { this.send(material.toString('hex')); } finally { material.fill(0); }
          continue;
        }
        if (line === 'SECURE DENIED') throw Error('Cannot unlock protected device');
        if (line === 'SECURE READY') {
          if (!this.#challenge) throw Error('Unexpected unlock response');
          this.#ready = true;
          continue;
        }
        if (line === marker) return lines;
        // Never send portable content to diagnostics. Drain the complete
        // response on I/O failure to keep the eject command usable.
        if (line.startsWith('CART WRITE ')) {
          try {
            if (!this.mediaWrite) throw Error('Unexpected cartridge write');
            await this.mediaWrite(line);
          } catch { this.mediaFault = true; }
          continue;
        }
        if (line.includes('Guru Meditation') || line === 'System degraded.') {
          throw new Error('Firmware boot failure');
        }
        if (!this.protected && serialDiagnostic(line)) console.log(line);
        lines.push(line);
      }
      throw new Error('UART stopped before ' + marker);
    } finally { clearTimeout(timer); }
  }

  send(command) {
    if (this.failed || !this.child.stdin.writable) throw new Error('UART offline');
    this.child.stdin.write(command + '\n');
  }

  async boot() {
    this.#challenge = this.#ready = false;
    const lines = await this.until('System ready.', 300000);
    if (this.protected && !this.#ready) throw Error('Firmware did not confirm device protection');
    const build = 'Build: ' + this.digest;
    if (![build, 'Core: ' + this.core, 'tasc.', 'Target: esp32s3', 'Storage: ready', 'Home'].every(line => lines.includes(line))
      || !lines.some(line => /^Heap free: [1-9]\d* bytes$/.test(line))) {
      throw new Error('Invalid boot report or mismatched ELF');
    }
    const report = appReport(lines);
    if (report && (report.reads !== 1 || report.writes !== 0)) throw new Error('Invalid startup app');
    inventory(lines, report && packageReport(lines, report.app));
    this.banner = [...lines.slice(lines.indexOf(build)).filter(line => serialDiagnostic(line) && !/^(WASM |PACKAGE |INSTALLED |NO APP$)/.test(line)), 'System ready.'];
  }

  async pm(command) {
    this.send('pm ' + command);
    // QEMU may leave the tail of a serial burst pending until the next RX
    // interrupt. An empty line is inert in shell_receive. Never resend data
    // or a commit, and keep the original deadline and acknowledgement checks.
    const transfer = /^(?:cart (?:data|block)|data) /.test(command);
    const wake = transfer && setInterval(() => {
      if (!this.failed && this.child.stdin.writable) this.child.stdin.write('\n');
    }, 500);
    let lines;
    try { lines = await this.until('PM END'); }
    finally { if (wake) clearInterval(wake); }
    const error = lines.find(line => line.startsWith('PM ERROR '));
    if (error?.includes('Storage unconfirmed')) throw new Error('Storage unconfirmed');
    if (error) throw rejected(error.slice(9));
    if (!lines.includes('PM OK')) throw new Error('Missing manager acknowledgement');
  }

  async manage(action, payload, approvedDigest) {
    const portableLaunch = action === 'launch' && this.mediaApps?.includes(payload?.toString('utf8'));
    if (this.mediaWrite && !portableLaunch) throw rejected('Eject the cartridge before changing local packages');
    let id, revision;
    if (action === 'install' || action === 'update') {
      const bytes = Buffer.from(payload);
      const info = inspect(bytes);
      if (info.digest !== approvedDigest) throw rejected('Package changed. Inspect it again before continuing.');
      ({ id, revision } = info);
      await this.pm([action, id, bytes.length, info.digest].join(' '));
      await sendBlocks(this, 'data', bytes);
      await this.pm('commit');
    } else {
      id = payload.toString('utf8');
      if (!['remove', 'launch'].includes(action) || id.length > 32 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id)) {
        throw rejected('Invalid app or action.');
      }
      await this.pm(action + ' ' + id);
    }
    const state = await this.snapshot('frame');
    const installed = state.apps.find(app => app.id === id);
    const active = installed?.events ? state.event : state.package;
    if (action === 'remove' ? installed : !installed || active?.id !== id ||
      (revision && (installed.revision !== revision || active.access !== 'read'))) {
      throw new Error('Unconfirmed app change');
    }
    return state;
  }

  async findRoute(flags, age, hops) {
    if (![flags, age, hops].every(v => Number.isInteger(v) && v >= 0) || flags > 4095 || age > 9999 || hops > 9)
      return 0;
    this.send('find-route ' + String(flags).padStart(4, '0') + String(age).padStart(4, '0') + hops);
    const lines = (await this.until('FIND END')).filter(line => line.startsWith('FIND '));
    if (lines.length !== 1 || !/^FIND [0-7]$/.test(lines[0])) throw Error('Invalid Find decision');
    return Number(lines[0].slice(5));
  }

  async snapshot(command, note) {
    if (command === 'reboot' && this.mediaWrite) throw rejected('Eject before rebooting');
    let frame = await this.readFrame(command, note);
    // Finish a Contacts search in bounded read-only steps after a key press.
    // The guest also accepts OK to continue from a bare serial terminal.
    if (command === 'open' || command.startsWith('key-')) {
      for (let i = 0; i < 16 && frame.event?.id === 'contacts' &&
        !frame.event.error && frame.event.ui?.caption === 'Searching / OK'; i++) {
        frame = await this.readFrame('newer');
      }
    }
    return frame;
  }

  async readFrame(command, note) {
    const select = command === 'app-rust' || command === 'app-go';
    const changeAccess = command === 'access-read' || command === 'access-write';
    const typing = command === 'cal-type' || command === 'clk-type';
    if (typing) {
      if (typeof note !== 'string' || !(command === 'cal-type' ? note.isWellFormed() && Buffer.byteLength(note) <= 79 && /^[^\x00-\x1f\x7f-\x9f]+$/u.test(note) : /^[ -~]{1,14}$/.test(note))) throw Error('Invalid calendar input');
      this.send(command + ' ' + note);
    } else if (select) {
      this.send('app ' + command.slice(4));
    } else if (changeAccess) {
      this.send('access ' + command.slice(7));
    } else if (command === 'paste' && note !== undefined) {
      if (typeof note !== 'string' || !/^[ -~]{1,31}$/.test(note)) throw Error('Invalid clipboard');
      const chunks = this.lastEvent?.id === 'contacts'
        ? contactChunks(this.lastEvent.ui, note) : [note];
      for (const chunk of chunks) this.send('paste-' + Buffer.from(chunk).toString('hex'));
    } else if (command === 'preview') {
      this.send(previewCommand(note));
    } else if (command === 'save') {
      const data = Buffer.from(note);
      if (!data.length || data.length > limit) throw new Error('Invalid note length');
      this.send('note set ' + data.toString('hex'));
    } else if (command === 'clear') {
      note = '';
      this.send('note clear');
    } else if (!commands.has(command)) {
      throw new Error('Invalid command');
    } else if (command !== 'frame') {
      this.send(command.startsWith('debug-') ? command.replace('-', ' ') : command);
      if (command.startsWith('gps-') && this.receiver && this.hostClock) this.send('fixutc ' + this.hostClock());
      if (command === 'reboot') {
        await this.boot();
        if (this.guestSession) this.send('link-guest');
        if (this.hostClock) this.send('sync ' + this.hostClock());
      }
    }
    if (!select && command !== 'status') this.send('app');
    this.send('prefs');
    this.send('features');
    this.send('runtime');
    this.send('event-status');
    this.send('frame');
    const log = await this.until('FRAME 240 320');
    const rows = await this.until('END FRAME');
    if (rows.length !== 320 || rows.some(row => !/^[0-9a-f]{60}$/.test(row))) {
      throw new Error('Invalid 240 × 320 monochrome frame');
    }
    if (this.mediaFault && this.mediaWrite) {
      throw Object.assign(Error('Portable save unconfirmed. Eject and check the cartridge.'), { code: 'CARTRIDGE_WRITE' });
    }
    this.mediaFault = false;
    const wasm = appReport(log);
    const pkg = wasm && packageReport(log, wasm.app);
    if (command === 'preview' && !log.includes('UI OK')) {
      if (!log.includes('UI ERROR')) throw new Error('Unconfirmed UI preview');
      throw Object.assign(new Error('UI preview denied'), {
        code: pkg?.access === 'read' ? 'READ_ONLY' : 'INVALID_PREVIEW',
      });
    }
    if (log.includes('ACCESS DENIED')) {
      throw Object.assign(new Error('Notes is read only'), { code: 'READ_ONLY' });
    }
    if (changeAccess && (log.includes('ACCESS ERROR') || pkg?.access !== command.slice(7))) {
      throw new Error('Unconfirmed permission change');
    }
    if (select && pkg?.id !== 'notes-' + command.slice(4)) throw new Error('Unconfirmed app selection');
    const state = { core: this.core, app: wasm?.app ?? 'none', wasm, package: pkg,
      apps: inventory(log, pkg), access: pkg?.access ?? 'read', display: displayReport(log), device: deviceReport(log), runtime: runtimeReport(log), finder: finderReport(log),
      calendar: calendarReport(log.find(line => line.startsWith('AGENDA '))),
      boot: this.banner, pixels: rows.join(''), output: [] };
    const launcher = log.find(line => line.startsWith('LAUNCHER '));
    if (launcher) state.launcher = launcher.slice(9);
    const widget = log.find(line => line.startsWith('WIDGET '));
    if (widget) {
      const report = widgetReport(widget);
      if (!state.apps.some(app => app.events && app.id === report.id)) throw Error('Unknown component app');
      state.event = { ...report, running: false, error: log.includes('EVENT ERROR') };
    }
    const event = log.find(line => line.startsWith('EVENT ') && line !== 'EVENT ERROR');
    if (event) {
      const match = /^EVENT ([a-z][a-z0-9-]{0,31}) (\d+) (\d+) ([01]) (read|write)$/.exec(event);
      if (!match || !state.apps.some(app => app.events && app.id === match[1]) ||
          Number(match[2]) > Number(match[3]) || !Number(match[3]) || Number(match[3]) > 3600)
        throw Error('Invalid event state');
      state.event = { id: match[1], remaining: Number(match[2]), duration: Number(match[3]),
        running: match[4] === '1', access: match[5], error: log.includes('EVENT ERROR') };
    }
    for (const line of log) {
      if (line === 'NO EVENT' || line.startsWith('RUNTIME ') || line.startsWith('DISPLAY ') || line.startsWith('DEVICE ')) continue;
      if (line.startsWith('CLIP ')) {
        if (command === 'copy' && /^CLIP (?:[0-9a-f]{2}){1,31}$/.test(line))
          state.clipboard = Buffer.from(line.slice(5), 'hex').toString('ascii');
        continue;
      }
      if (line.startsWith('NOTE ')) {
        if (!/^NOTE (?:[0-9a-f]{2}){0,512}$/.test(line)) throw new Error('Notes unavailable');
        state.note = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.from(line.slice(5), 'hex'));
      } else if (serialDiagnostic(line)) state.output.push(line);
    }
    if (!typing && command !== 'preview' && command !== 'paste' && note !== undefined && (!log.includes('Saved.') || state.note !== note)) {
      throw new Error('Firmware did not confirm the write');
    }
    this.lastEvent = state.event;
    return state;
  }
}

export async function startDevice(layout, path, key) {
  if (key !== undefined && (!(key instanceof Uint8Array) || key.length !== 32)) throw Error('Invalid device key');
  prepareFlash(layout, path, key !== undefined);
  const device = new Console(layout, path, key);
  try {
    await device.boot();
    return device;
  } catch (error) {
    await device.close();
    throw error;
  }
}

export async function runDevice(layout, path, run, key) {
  const device = await startDevice(layout, path, key);
  const stop = () => { void device.close(); };
  process.once('SIGTERM', stop);
  try {
    return await run(device);
  } finally {
    process.off('SIGTERM', stop);
    await device.close();
  }
}
