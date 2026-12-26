// SPDX-License-Identifier: MPL-2.0
import { randomBytes, randomUUID } from 'node:crypto';
import { constants, copyFileSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { stripTypeScriptTypes } from 'node:module';
import { once } from 'node:events';
import { commands, linkCommands, displayWrites, inspect, limit, maxPackageBytes, panel, startDevice } from './console.mjs';
import { buildImage, cores, selectCore } from './flash.mjs';
import { cartridge, encryptedExport, importProtected, MAX_MEDIA_BYTES, selectedDatabase, parseKey, secureOverhead } from './cartridge.mjs';
import { validateOptions } from '../../simulator/media.ts';
import { devices, isDevice } from '../../simulator/devices.ts';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const assets = new Map([
  ...['calculator', 'ledger', 'contacts', 'secure-note', 'units', 'pack', 'trail', 'mesh', 'find-me'].flatMap(id =>
    (id === 'find-me' ? [id] : [id, id + '-go']).map(file => ['/' + file + '.tasc',
      ['application/octet-stream', readFileSync('/examples/' + id + '/dist/' + file + '.tasc')]])),
  ...['calendar', 'clock', 'tasks'].map(id => ['/examples/' + id + '.tasc',
    ['application/octet-stream', readFileSync('/examples/' + id + '/dist/' + id + '.tasc')]]),
  ['/timer.tasc', ['application/octet-stream', readFileSync('/project/apps/timer.tasc')]],
  ['/timer-go.tasc', ['application/octet-stream', readFileSync('/project/apps/timer-go.tasc')]],
  ['/', ['text/html', read('index.html').replace('{{panel}}', panel.panel).replace('{{touch}}', panel.touch)
    .replace('{{palette}}', panel.palette).replace('{{refresh}}', panel.refresh).replace('{{output}}', panel.output)]],
  ['/screen.css', ['text/css', read('screen.css')]],
  ['/screen.js', ['text/javascript', stripTypeScriptTypes(read('screen.ts'))]],
  ['/symbol.svg', ['image/svg+xml', read('../../simulator/symbol.svg')]],
  ['/simulator/devices.ts', ['text/javascript', stripTypeScriptTypes(read('../../simulator/devices.ts'))]],
  ['/simulator/caret.ts', ['text/javascript', stripTypeScriptTypes(read('../../simulator/caret.ts'))]],
  ['/simulator/widget-input.ts', ['text/javascript', stripTypeScriptTypes(read('../../simulator/widget-input.ts'))]],
  ...['find-panel', 'find-network', 'find-link', 'find-gateway'].map(name =>
    ['/simulator/' + name + '.ts', ['text/javascript', stripTypeScriptTypes(read('../../simulator/' + name + '.ts'))]]),
  ['/simulator/finder.ts', ['text/javascript', stripTypeScriptTypes(read('../../simulator/finder.ts'))]],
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

export async function serve({ directory = '/data', port = Number(process.env.PORT ?? 4178),
  protectedMode = process.env.TASC_PROTECTED === '1' } = {}) {
  const prefix = directory + (protectedMode ? '/secure-' : '/');
  const paths = Object.fromEntries(devices.map(id => [
    id, prefix + 'screen' + (id === 'A' ? '' : '-' + id.toLowerCase()) + '.bin',
  ]));
  const cartPath = prefix + 'portable.tascart';
  const lockedStatus = () => ({ protected: true, exists: existsSync(cartPath), mounted: false, options: null, id: '', generation: 0,
    apps: [], contactsBytes: 0, calculatorBytes: 0, files: [] });
  let unit = 'A';
  let cart = protectedMode ? null : await cartridge(cartPath);
  let session, deviceKey, expiry, guestDir;
  // Guest flash is encrypted with a throwaway key on the container's RAM
  // filesystem. Every boot path, including fallback, stays off private flash.
  const flash = id => guestDir ? guestDir + '/guest.bin' : paths[id];
  let layout = await buildImage(selectCore(), true);
  let device = protectedMode ? null : await startDevice(layout, paths[unit]);
  let busy = false;
  let lockRequested = false;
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
    deviceKey?.fill(0);
    clearTimeout(expiry);
    void device?.close();
  }

  function supervise(current) {
    if (guestDir) {
      current.guestSession = true;
      current.send('link-guest');
    }
    void current.closed.then(() => {
      if (device === current && !switching) shutdown('QEMU stopped unexpectedly');
    });
  }

  async function lock() {
    clearTimeout(expiry);
    const previous = device;
    session = undefined;
    device = null;
    deviceKey?.fill(0);
    deviceKey = undefined;
    cart?.disconnect(previous);
    cart = null;
    await previous?.close();
    if (guestDir) {
      rmSync(guestDir, { recursive: true, force: true });
      guestDir = undefined;
    }
  }

  function expire() {
    clearTimeout(expiry);
    expiry = setTimeout(() => {
      if (busy) { expire(); return; }
      busy = true;
      void lock().finally(() => { busy = false; });
    }, 10 * 60 * 1000);
  }

  async function switchDevice(core, nextUnit) {
    if (device.core === core && unit === nextUnit) return;
    // Keep the current device running while compiling the other image.
    const next = device.core === core ? layout : await buildImage(core, true);
    if (stopping) throw new Error('Stopping');
    switching = true;
    const path = flash(nextUnit);
    const backup = path + '.previous';
    const existing = existsSync(path);
    try {
      await device.close();
      if (existing) copyFileSync(path, backup, constants.COPYFILE_EXCL);
      try {
        device = await startDevice(next, path, deviceKey);
      } catch (error) {
        if (existing) renameSync(backup, path);
        throw error;
      }
    } catch (error) {
      console.error('Boot failed. Restoring device ' + unit + ' with ' + layout.core);
      try {
        device = await startDevice(layout, flash(unit), deviceKey);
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
      if (protectedMode && /^\/(?:\?device=[A-Z])?$/.test(url)) {
        const mode = devices.filter(id => existsSync(paths[id])).join('');
        return reply(200, 'text/html', assets.get('/')[1].replace('<body>', '<body data-protected="' + mode + '">'));
      }
      const asset = assets.get(url);
      return asset ? reply(200, ...asset) : reply(404);
    }
    const { host, origin } = headers;
    if (method !== 'POST' || ![`127.0.0.1:${port}`, `localhost:${port}`].includes(host)
        || origin !== 'http://' + host || headers['x-tasc-console'] !== '1') return reply(403);
    // The local Link CLI acts as a virtual phone. It cannot navigate,
    // approve enrollment, fetch screens or access protected/guest sessions.
    if (url === '/nearby') {
      if (protectedMode || headers['content-type'] !== 'text/plain') return reply(403);
      const input = (await readBody(request, 20))?.toString('utf8');
      if (!linkCommands.has(input)) return reply(400);
      if (busy) return reply(409);
      busy = true;
      try {
        const { result } = (await device.snapshot(input)).finder;
        return reply(200, 'application/json', JSON.stringify({ result: result ?? 'unavailable' }));
      } catch {
        return reply(503);
      } finally { busy = false; }
    }
    const command = url.slice(7);
    if (protectedMode && (command === 'unlock' || command === 'guest')) {
      if (busy || device) return reply(409, 'text/plain', 'Lock the active monitor session first.');
      busy = true;
      try {
        if (command === 'guest') {
          const selected = (await readBody(request, 1))?.toString();
          if (!isDevice(selected)) return reply(400);
          unit = selected;
          guestDir = mkdtempSync('/dev/shm/tasc-guest-');
          deviceKey = randomBytes(32);
        } else {
          const input = await readBody(request, 66);
          if (input?.length !== 66 || !/^[A-Z][01][0-9a-f]{64}$/.test(input.toString())) return reply(400);
          unit = String.fromCharCode(input[0]);
          // A missing flash never triggers silent provisioning under a mistyped code.
          if (existsSync(paths[unit]) !== (input[1] === 49)) return reply(409, 'text/plain', 'Reload the monitor and check the device.');
          if (/^0{64}$/.test(input.subarray(2).toString())) return reply(400, 'text/plain', 'Generate a new code.');
          deviceKey = Buffer.from(input.subarray(2).toString(), 'hex');
          input.fill(0);
        }
        device = await startDevice(layout, flash(unit), deviceKey);
        if (guestDir) {
          // Only the two bundled database readers go into temporary slots.
          for (const id of ['contacts', 'calculator']) {
            const bytes = assets.get('/' + id + '.tasc')[1];
            await device.manage('install', bytes, inspect(bytes).digest);
          }
          await device.snapshot('home');
        }
        supervise(device);
        session = randomUUID();
        revision = randomUUID();
        expire();
        return reply(200, 'application/json', JSON.stringify({ session, revision }));
      } catch {
        await lock();
        return reply(403, 'text/plain', 'Cannot unlock device. Check the code and firmware.');
      } finally { busy = false; }
    }
    if (protectedMode) {
      if (!session || headers['x-tasc-session'] !== session) return reply(401);
      if (command === 'lock') {
        if (busy) {
          // Revoke access immediately. Let the active write finish before
          // releasing the cartridge and shutting down the firmware.
          session = undefined;
          clearTimeout(expiry);
          lockRequested = true;
          return reply(202);
        }
        busy = true;
        try { await lock(); return reply(204); } finally { busy = false; }
      }
      if (command === 'device-a' || command === 'device-b' || /^cart-(?:file-|.*-db$)/.test(command))
        return reply(403);
      if (!['frame','preview'].includes(command)) expire();
    }
    if (url === '/find-route') {
      if (guestDir || headers['x-tasc-revision'] !== revision || headers['content-type'] !== 'text/plain') return reply(403);
      const input = (await readBody(request, 11))?.toString('utf8') ?? '';
      if (!/^\d{1,4} \d{1,4} \d$/.test(input)) return reply(400);
      if (busy) return reply(409);
      busy = true;
      try {
        const decision = await device.findRoute(...input.split(' ').map(Number));
        return reply(200, 'text/plain', String(decision));
      } catch {
        return reply(503);
      } finally {
        if (lockRequested) {
          lockRequested = false;
          await lock();
        }
        busy = false;
      }
    }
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
    let payload, cartKey, unlockCode;
    async function cartridgeKey(body) {
      const code = body.subarray(0, 64).toString();
      body.fill(0, 0, 64);
      if (code.toLowerCase() === deviceKey?.toString('hex')) throw Error('Use a separate cartridge code.');
      if (command === 'cart-mount') unlockCode = code;
      return parseKey(code);
    }
    if (command === 'cart-mount') {
      try {
        let body = await readBody(request, protectedMode ? 192 : 128);
        if (body && protectedMode) {
          cartKey = await cartridgeKey(body);
          body = body.subarray(64);
        }
        if (!body) return reply(400);
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
        validateOptions(payload);
      } catch { return reply(400, 'text/plain', protectedMode ? 'Check the options and use a separate cartridge code.' : 'Choose apps, a note or an agenda.'); }
    } else if (command === 'cart-import') {
      try {
        payload = await readBody(request, MAX_MEDIA_BYTES + (protectedMode ? secureOverhead + 64 : 0));
        if (payload && protectedMode) {
          cartKey = await cartridgeKey(payload);
          payload = payload.subarray(64);
        }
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
    if (protectedMode && (!session || headers['x-tasc-session'] !== session)) return reply(401);
    const medium = cart?.status() ?? lockedStatus();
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
      const cartridge = cart?.status() ?? lockedStatus();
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
            const bytes = protectedMode ? encryptedExport(cartPath) : database ? cart.database(database) : file ? cart.readFile(Number(file[1])) : await cart.export();
            response.setHeader('Content-Disposition', 'attachment');
            return reply(200, 'application/octet-stream', bytes);
          }
          if (command === 'cart-mount') {
            if (protectedMode) cart = await cartridge(cartPath, cartKey, { existingOnly: !!guestDir });
            await cart.mount(device, payload, unlockCode);
          } else if (command === 'cart-eject') {
            await cart.eject(device);
            if (protectedMode) cart = null;
          } else if (protectedMode) await importProtected(cartPath, payload, cartKey, { requirePreviousKey: !!guestDir });
          else await cart.import(payload);
        } catch (error) {
          if (protectedMode && !cart?.status().mounted) cart = null;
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
      if (protectedMode) { state.boot = []; state.output = []; }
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
    } finally {
      if (lockRequested) {
        lockRequested = false;
        await lock();
      }
      busy = false;
    }
  });
  server.listen(port, '0.0.0.0');
  await once(server, 'listening');
  console.log(`Tasc firmware screen at http://127.0.0.1:${port}`);
  if (device) supervise(device);
  const stop = () => shutdown();
  process.once('SIGTERM', stop);
  return async () => {
    process.off('SIGTERM', stop);
    server.close();
    await lock();
  };
}

if (import.meta.main) await serve();
