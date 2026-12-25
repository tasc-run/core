// SPDX-License-Identifier: MPL-2.0
import { randomUUID } from 'node:crypto';
import { constants, copyFileSync, existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { stripTypeScriptTypes } from 'node:module';
import { once } from 'node:events';
import { commands, displayWrites, inspect, limit, maxPackageBytes, panel, startDevice } from './console.mjs';
import { buildImage, cores, selectCore } from './flash.mjs';
import { cartridge, MAX_MEDIA_BYTES, selectedDatabase } from './cartridge.mjs';
import { validateOptions } from '../../simulator/media.ts';

const port = Number(process.env.PORT ?? 4178);
const paths = { A: '/data/screen.bin', B: '/data/screen-b.bin' };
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
  let unit = 'A';
  const cart = await cartridge('/data/portable.tascart');
  let layout = await buildImage(selectCore(), true);
  let device = await startDevice(layout, paths[unit]);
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

  async function switchDevice(core, nextUnit) {
    if (device.core === core && unit === nextUnit) return;
    // Keep the current device running while compiling the other image.
    const next = device.core === core ? layout : await buildImage(core, true);
    if (stopping) throw new Error('Stopping');
    switching = true;
    const path = paths[nextUnit];
    const backup = path + '.previous';
    const existing = existsSync(path);
    try {
      await device.close();
      if (existing) copyFileSync(path, backup, constants.COPYFILE_EXCL);
      try {
        device = await startDevice(next, path);
      } catch (error) {
        if (existing) renameSync(backup, path);
        throw error;
      }
    } catch (error) {
      console.error('Boot failed. Restoring device ' + unit + ' with ' + layout.core);
      try {
        device = await startDevice(layout, paths[unit]);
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
    unit = nextUnit;
    if (existing) rmSync(backup, { force: true });
  }

  const server = createServer({ requestTimeout: 10000 }, async (request, response) => {
    function reply(status, type = 'text/plain', body = '') {
      response.writeHead(status, {
        'Content-Type': type === 'application/octet-stream' ? type : type + '; charset=utf-8', 'Cache-Control': 'no-store',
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
    const nextUnit = command === 'device-a' ? 'A' : command === 'device-b' ? 'B' : undefined;
    const media = ['cart-mount', 'cart-eject', 'cart-import'].includes(command);
    const file = /^cart-file-(0|[1-9]\d{0,3})$/.exec(command);
    const database = /^cart-(calculator|contacts)-db$/.exec(command)?.[1];
    const download = command === 'cart-export' || database || Boolean(file);
    const upload = ['install', 'update', 'inspect'].includes(command);
    const manager = upload || command === 'remove' || command === 'launch';
    const write = media || Boolean(nextUnit) || (manager && command !== 'inspect') || command === 'save' || command === 'clear' || Boolean(target)
      || ['event-write', 'event-read', 'reset', 'up', 'down'].includes(command)
      || command === 'access-read' || command === 'access-write'
      || command === 'app-rust' || command === 'app-go' || command === 'reboot' || displayWrites.has(command);
    const preview = command === 'preview';
    if (!url.startsWith('/input/') || !(commands.has(command) || write || manager || preview || download)) return reply(400);
    let payload;
    if (command === 'cart-mount') {
      try {
        const body = await readBody(request, 128);
        if (!body) return reply(400);
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
        validateOptions(payload);
      } catch { return reply(400, 'text/plain', 'Choose apps, a note or an agenda.'); }
    } else if (command === 'cart-import') {
      try {
        payload = await readBody(request, MAX_MEDIA_BYTES);
        if (!payload) return reply(400, 'text/plain', 'Invalid cartridge size.');
      } catch { return reply(400); }
    } else if (preview) {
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
    if ((write || manager || preview || refresh || download) && headers['x-tasc-revision'] !== revision) return reply(412);
    const medium = cart.status();
    if (medium.mounted) {
      const portableLaunch = command === 'launch' && selectedDatabase(medium.options, payload?.toString('utf8'));
      if (nextUnit || target || (manager && !portableLaunch) || command === 'reboot' ||
          (medium.options?.note && (command.startsWith('app-') || command.startsWith('access-'))) ||
          ['cart-mount', 'cart-import', 'cart-export'].includes(command))
        return reply(409, 'text/plain', 'Eject the cartridge first.');
      if (medium.options?.note && medium.options.readOnly && (command === 'save' || command === 'clear'))
        return reply(409, 'text/plain', 'The cartridge is read only.');
      if (database && !medium[database + 'Bytes']) return reply(409, 'text/plain', 'No mounted app database.');
    } else if (command === 'cart-eject' || file || database) return reply(409, 'text/plain', 'No cartridge inserted.');
    busy = true;
    const previous = revision;
    const mediaState = () => {
      const cartridge = cart.status();
      // The lab can offer a new insertion without listing detached file names.
      if (!cartridge.mounted) cartridge.files = [];
      return { revision, unit, cartridge };
    };
    const mediaError = message => reply(422, 'application/json', JSON.stringify({ message, ...mediaState() }));
    try {
      if (command === 'inspect') return reply(200, 'application/json', JSON.stringify(inspect(payload)));
      if (write) revision = randomUUID();
      if (target || nextUnit) await switchDevice(target ?? device.core, nextUnit ?? unit);
      if (media || download) {
        try {
          if (download) {
            const bytes = database ? cart.database(database) : file ? cart.readFile(Number(file[1])) : await cart.export();
            response.setHeader('Content-Disposition', 'attachment');
            return reply(200, 'application/octet-stream', bytes);
          }
          if (command === 'cart-mount') await cart.mount(device, payload);
          else if (command === 'cart-eject') await cart.eject(device);
          else await cart.import(payload);
        } catch (error) {
          return mediaError(error.message);
        }
      }
      // Only the monitor supplies wall time. Tests control the UART clock explicitly.
      device.hostClock = () => new Date().toISOString().slice(0, 16).replace('T', ' ');
      const utc = device.hostClock();
      device.send('sync ' + utc);
      if (command.startsWith('gps-')) device.receiver = command !== 'gps-off';
      if (command === 'reboot') device.receiver = false;
      if (device.receiver && !command.startsWith('gps-')) device.send('fixutc ' + utc);
      const state = manager ? await device.manage(command, payload, headers['x-tasc-digest'])
        : await device.snapshot(target || nextUnit || media ? 'frame' : command, media ? undefined : payload);
      reply(200, 'application/json', JSON.stringify({ ...state, ...mediaState() }));
    } catch (error) {
      if (error?.code === 'CARTRIDGE_WRITE') return mediaError(error.message);
      if (error?.code === 'APP_MANAGER') {
        revision = previous;
        return reply(422, 'text/plain', error.message);
      }
      if (error?.code === 'READ_ONLY') return reply(403);
      if (error?.code === 'INVALID_PREVIEW') return reply(400);
      if (target || nextUnit) console.error('No confirmed boot for ' + (target ?? nextUnit));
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
