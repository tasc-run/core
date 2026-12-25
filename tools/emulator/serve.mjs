// SPDX-License-Identifier: MPL-2.0
import { randomUUID } from 'node:crypto';
import { copyFileSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { stripTypeScriptTypes } from 'node:module';
import { once } from 'node:events';
import { commands, displayWrites, inspect, limit, maxPackageBytes, panel, startDevice } from './console.mjs';
import { buildImage, cores, selectCore } from './flash.mjs';

const port = Number(process.env.PORT ?? 4178);
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const assets = new Map([
  ['/calculator.tasc', ['application/octet-stream', readFileSync('/examples/calculator/dist/calculator.tasc')]],
  ['/calculator-go.tasc', ['application/octet-stream', readFileSync('/examples/calculator/dist/calculator-go.tasc')]],
  ['/ledger.tasc', ['application/octet-stream', readFileSync('/examples/ledger/dist/ledger.tasc')]],
  ['/ledger-go.tasc', ['application/octet-stream', readFileSync('/examples/ledger/dist/ledger-go.tasc')]],
  ['/contacts.tasc', ['application/octet-stream', readFileSync('/examples/contacts/dist/contacts.tasc')]],
  ['/contacts-go.tasc', ['application/octet-stream', readFileSync('/examples/contacts/dist/contacts-go.tasc')]],
  ...['calendar', 'clock', 'tasks'].map(id => ['/examples/' + id + '.tasc',
    ['application/octet-stream', readFileSync('/examples/' + id + '/dist/' + id + '.tasc')]]),
  ['/timer.tasc', ['application/octet-stream', readFileSync('/project/apps/timer.tasc')]],
  ['/timer-go.tasc', ['application/octet-stream', readFileSync('/project/apps/timer-go.tasc')]],
  ['/', ['text/html', read('index.html').replace('{{panel}}', panel.panel).replace('{{touch}}', panel.touch)
    .replace('{{palette}}', panel.palette).replace('{{refresh}}', panel.refresh).replace('{{output}}', panel.output)]],
  ['/screen.css', ['text/css', read('screen.css')]],
  ['/screen.js', ['text/javascript', stripTypeScriptTypes(read('screen.ts'))]],
  ['/symbol.svg', ['image/svg+xml', read('../../simulator/symbol.svg')]],
  ['/simulator/caret.ts', ['text/javascript', stripTypeScriptTypes(read('../../simulator/caret.ts'))]],
  ['/simulator/input.ts', ['text/javascript', stripTypeScriptTypes(read('../../simulator/input.ts'))]],
  ['/wordmark.svg', ['image/svg+xml', read('../../simulator/wordmark.svg')]],
]);

async function readBody(request, maximum) {
  const size = Number(request.headers['content-length']);
  if (!Number.isInteger(size) || size < 1 || size > maximum) return null;
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  return bytes.length === size ? bytes : null;
}

function decodeNote(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  return /[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(text) ? null : text;
}

async function serve() {
  const path = '/data/screen.bin';
  let layout = await buildImage(selectCore(), true);
  let device = await startDevice(layout, path);
  let busy = false;
  let stopping = false;
  let switching = false;
  let revision = randomUUID();

  function shutdown(reason) {
    if (stopping) return;
    stopping = true;
    if (reason) {
      console.error(reason);
      process.exitCode = 1;
    }
    server.close();
    void device.close();
  }

  function supervise(current) {
    void current.closed.then(() => {
      if (device === current && !switching) shutdown('QEMU stopped unexpectedly');
    });
  }

  async function switchCore(core) {
    if (device.core === core) return;
    // Keep the current device running while compiling the other image.
    const next = await buildImage(core, true);
    if (stopping) throw new Error('Stopping');
    switching = true;
    const backup = path + '.previous';
    try {
      await device.close();
      copyFileSync(path, backup);
      try {
        device = await startDevice(next, path);
      } catch (error) {
        renameSync(backup, path);
        throw error;
      }
    } catch (error) {
      console.error('Core startup failed. Restoring ' + layout.core);
      try {
        device = await startDevice(layout, path);
      } catch {
        shutdown('Unable to restart the previous Core');
      }
      throw error;
    } finally {
      switching = false;
      if (stopping) await device.close();
      else supervise(device);
    }
    layout = next;
    rmSync(backup, { force: true });
  }

  const server = createServer({ requestTimeout: 10000 }, async (request, response) => {
    function reply(status, type = 'text/plain', body = '') {
      response.writeHead(status, {
        'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      }).end(body);
    }
    const { method, url, headers } = request;
    if (method === 'GET') {
      const asset = assets.get(url);
      return asset ? reply(200, ...asset) : reply(404);
    }
    const { host, origin } = headers;
    if (method !== 'POST' || ![`127.0.0.1:${port}`, `localhost:${port}`].includes(host)
        || origin !== 'http://' + host || headers['x-tasc-console'] !== '1') return reply(403);
    const command = url.slice(7);
    const target = cores.find(name => command === 'boot-' + name);
    const upload = ['install', 'update', 'inspect'].includes(command);
    const manager = upload || command === 'remove' || command === 'launch';
    const write = (manager && command !== 'inspect') || command === 'save' || command === 'clear' || Boolean(target)
      || ['event-write', 'event-read', 'reset', 'up', 'down'].includes(command)
      || command === 'access-read' || command === 'access-write'
      || command === 'app-rust' || command === 'app-go' || command === 'reboot' || displayWrites.has(command);
    const preview = command === 'preview';
    if (!url.startsWith('/input/') || !(commands.has(command) || write || manager || preview)) return reply(400);
    let payload;
    if (preview) {
      try {
        // JSON can encode one input byte as six ASCII characters (\uXXXX).
        const body = await readBody(request, 6 * limit + 128);
        if (!body) return reply(400);
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch { return reply(400); }
    } else if (command === 'cal-type' || command === 'clk-type') {
      try {
        const bytes = await readBody(request, command === 'cal-type' ? 79 : 14);
        if (!bytes || !bytes.length) return reply(400);
        payload = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        if (/[\x00-\x1f\x7f-\x9f]/.test(payload) || (command === 'clk-type' && /[^ -~]/.test(payload))) return reply(400);
      } catch { return reply(400); }
    } else if (command === 'paste' && request.headers['content-length'] !== '0') {
      try {
        const bytes = await readBody(request, 31);
        if (bytes === null || bytes?.some(c => c < 32 || c > 126)) return reply(400);
        if (bytes?.length) payload = bytes.toString('ascii');
      } catch { return reply(400); }
    } else if (command === 'save' || manager) {
      try {
        payload = await readBody(request, upload ? maxPackageBytes : manager ? 32 : limit);
        if (payload && command === 'save') payload = decodeNote(payload);
      } catch { return reply(400); }
      if (payload === null) return reply(400, 'text/plain', 'Invalid input size or encoding.');
    }
    // Only one UART request may be in flight. Never silently replace edits
    // made by another tab or after a new monitor session. A lost reply can
    // still follow a successful switch or write, so retire the revision first.
    if (busy) return reply(409);
    const refresh = command === 'frame' && headers['x-tasc-revision'];
    if ((write || manager || preview || refresh) && headers['x-tasc-revision'] !== revision) return reply(412);
    busy = true;
    const previous = revision;
    try {
      if (command === 'inspect') return reply(200, 'application/json', JSON.stringify(inspect(payload)));
      if (write) revision = randomUUID();
      if (target) await switchCore(target);
      // Only the monitor supplies wall time. Tests control the UART clock explicitly.
      device.hostClock = () => new Date().toISOString().slice(0, 16).replace('T', ' ');
      const utc = device.hostClock();
      device.send('sync ' + utc);
      if (command.startsWith('gps-')) device.receiver = command !== 'gps-off';
      if (command === 'reboot') device.receiver = false;
      if (device.receiver && !command.startsWith('gps-')) device.send('fixutc ' + utc);
      const state = manager ? await device.manage(command, payload, headers['x-tasc-digest'])
        : await device.snapshot(target ? 'frame' : command, payload);
      reply(200, 'application/json', JSON.stringify({ ...state, revision }));
    } catch (error) {
      if (error?.code === 'APP_MANAGER') {
        revision = previous;
        return reply(422, 'text/plain', error.message);
      }
      if (error?.code === 'READ_ONLY') return reply(403);
      if (error?.code === 'INVALID_PREVIEW') return reply(400);
      if (target) console.error('No confirmed boot for ' + target);
      reply(503, 'text/plain', 'No confirmed response from QEMU');
    } finally { busy = false; }
  });
  server.listen(port, '0.0.0.0');
  await once(server, 'listening');
  console.log(`Tasc firmware screen at http://127.0.0.1:${port}`);
  supervise(device);
  process.once('SIGTERM', () => shutdown());
}

await serve();
