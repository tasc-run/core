// SPDX-License-Identifier: MPL-2.0
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { stripTypeScriptTypes } from 'node:module';
import { once } from 'node:events';
import { commands, limit, runDevice } from './console.mjs';
import { buildImage } from './flash.mjs';

const port = 4178;
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const assets = new Map([
  ['/', ['text/html', read('index.html')]],
  ['/screen.css', ['text/css', read('screen.css')]],
  ['/screen.js', ['text/javascript', stripTypeScriptTypes(read('screen.ts'))]],
  ['/wordmark.svg', ['image/svg+xml', read('../../simulator/wordmark.svg')]],
]);

async function readNote(request) {
  const size = Number(request.headers['content-length']);
  if (!Number.isInteger(size) || size < 1 || size > limit) return null;
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  if (bytes.length !== size) return null;
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  return /[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(text) ? null : text;
}

async function serve(device) {
  let busy = false;
  let revision = randomUUID();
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
    const write = command === 'save' || command === 'clear';
    if (!url.startsWith('/input/') || !(commands.has(command) || write)) return reply(400);
    let note;
    if (command === 'save') {
      try { note = await readNote(request); } catch { return reply(400); }
      if (note === null) return reply(400);
    }
    // Only one UART request may be in flight. Never silently replace edits
    // made by another tab or after a new monitor session.
    if (busy) return reply(409);
    if (write && headers['x-tasc-revision'] !== revision) return reply(412);
    busy = true;
    try {
      const state = await device.snapshot(command, note);
      if (write) revision = randomUUID();
      reply(200, 'application/json', JSON.stringify({ ...state, revision }));
    } catch {
      reply(503, 'text/plain', 'No confirmed response from QEMU');
    } finally { busy = false; }
  });
  server.listen(port, '0.0.0.0');
  await once(server, 'listening');
  console.log(`Tasc firmware screen at http://127.0.0.1:${port}`);
  try { await device.closed; }
  finally { server.close(); }
}

const build = 'build/screen';
await runDevice(build, buildImage(build), '/data/screen.bin', serve);
