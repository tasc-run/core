// SPDX-License-Identifier: MPL-2.0
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { prepareFlash, qemuArgs } from './flash.mjs';

export const commands = new Set([
  'home', 'up', 'down', 'open', 'back', 'splash', 'status', 'reboot', 'frame', 'notes',
]);
export const limit = 512;

function appReport(lines) {
  const found = lines.findLast(line => line.startsWith('WASM '));
  const fields = /^WASM (rust|go) bytes=(\d+) reads=(\d+) writes=(\d+) checks=3$/.exec(found);
  if (!fields || !Number(fields[2]) || !Number(fields[3])) throw new Error('Missing WebAssembly report');
  return { app: fields[1], bytes: Number(fields[2]), reads: Number(fields[3]), writes: Number(fields[4]) };
}

function packageReport(lines, app) {
  const found = lines.findLast(line => line.startsWith('PACKAGE '));
  const fields = /^PACKAGE (notes-(?:rust|go)) revision=([1-9]\d*) requested=(read(?:,write)?) access=(read|write)$/.exec(found);
  if (!fields || fields[1] !== 'notes-' + app || (fields[4] === 'write' && fields[3] === 'read')) {
    throw new Error('Invalid firmware package report');
  }
  return { id: fields[1], revision: Number(fields[2]), requested: fields[3].split(','), access: fields[4] };
}

class Console {
  constructor({ build, core }, path) {
    this.core = core;
    this.digest = createHash('sha256').update(readFileSync(join(build, 'tasc.elf'))).digest('hex').slice(0, 8);
    this.child = spawn('idf.py', qemuArgs(build, path), {
      stdio: ['pipe', 'pipe', 'inherit'], detached: true,
    });
    this.closed = once(this.child, 'close');
    this.lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
    this.child.stdin.on('error', () => { this.failed = true; });
  }

  async close() {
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
        if (line === marker) return lines;
        if (line.includes('Guru Meditation') || line === 'System degraded.') {
          throw new Error('Firmware boot failure');
        }
        // Never log a note or its framebuffer, even when a test fails.
        if (!line.startsWith('NOTE ') && !/^[0-9a-f]{60}$/.test(line)) console.log(line);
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
    const lines = await this.until('System ready.', 300000);
    const build = 'Build: ' + this.digest;
    if (![build, 'Core: ' + this.core, 'tasc.', 'Target: esp32s3', 'Storage: ready', 'Home'].every(line => lines.includes(line))
      || !lines.some(line => /^Heap free: [1-9]\d* bytes$/.test(line))) {
      throw new Error('Invalid boot report or mismatched ELF');
    }
    const report = appReport(lines);
    if (report.app !== 'rust' || report.reads !== 1 || report.writes !== 0) throw new Error('Invalid startup app');
    packageReport(lines, report.app);
    this.banner = [...lines.slice(lines.indexOf(build)).filter(line => !/^(WASM|PACKAGE) /.test(line)), 'System ready.'];
  }

  async snapshot(command, note) {
    const select = command === 'app-rust' || command === 'app-go';
    const changeAccess = command === 'access-read' || command === 'access-write';
    if (select) {
      this.send('app ' + command.slice(4));
    } else if (changeAccess) {
      this.send('access ' + command.slice(7));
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
      this.send(command);
      if (command === 'reboot') await this.boot();
    }
    if (!select && command !== 'status') this.send('app');
    this.send('frame');
    const log = await this.until('FRAME 240 320');
    const rows = await this.until('END FRAME');
    if (rows.length !== 320 || rows.some(row => !/^[0-9a-f]{60}$/.test(row))) {
      throw new Error('Invalid 240 × 320 monochrome frame');
    }
    const wasm = appReport(log);
    const pkg = packageReport(log, wasm.app);
    if (log.includes('ACCESS DENIED')) {
      throw Object.assign(new Error('Notes is read only'), { code: 'READ_ONLY' });
    }
    if (changeAccess && (log.includes('ACCESS ERROR') || pkg.access !== command.slice(7))) {
      throw new Error('Unconfirmed permission change');
    }
    if (select && wasm.app !== command.slice(4)) throw new Error('Unconfirmed app selection');
    const state = { core: this.core, app: wasm.app, wasm, package: pkg, access: pkg.access,
      boot: this.banner, pixels: rows.join(''), output: [] };
    for (const line of log) {
      if (line.startsWith('NOTE ')) {
        if (!/^NOTE (?:[0-9a-f]{2}){0,512}$/.test(line)) throw new Error('Notes unavailable');
        state.note = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.from(line.slice(5), 'hex'));
      } else state.output.push(line);
    }
    if (note !== undefined && (!log.includes('Saved.') || state.note !== note)) {
      throw new Error('Firmware did not confirm the write');
    }
    return state;
  }
}

export async function startDevice(layout, path) {
  prepareFlash(layout, path);
  const device = new Console(layout, path);
  try {
    await device.boot();
    return device;
  } catch (error) {
    await device.close();
    throw error;
  }
}

export async function runDevice(layout, path, run) {
  const device = await startDevice(layout, path);
  const stop = () => { void device.close(); };
  process.once('SIGTERM', stop);
  try {
    return await run(device);
  } finally {
    process.off('SIGTERM', stop);
    await device.close();
  }
}
