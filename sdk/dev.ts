// SPDX-License-Identifier: MPL-2.0
import { once } from 'node:events';
import { readFileSync, watch } from 'node:fs';
import { createServer } from 'node:http';
import { stripTypeScriptTypes } from 'node:module';
import { adapters, featureMask } from '../firmware/drivers/device.ts';
import { build } from './build.ts';
import type { Language } from './tsx.ts';

const read = (file: string) => readFileSync(new URL(file, import.meta.url));

export async function dev(folder: string, language: Language | undefined, port: number) {
  const assets = new Map<string, [string, string | Buffer]>([
    ['/', ['text/html', read('preview.html')]],
    ['/preview.js', ['text/javascript', stripTypeScriptTypes(read('preview.ts').toString())]],
    ['/simulator/core/query.ts', ['text/javascript', stripTypeScriptTypes(read('../simulator/core/query.ts').toString())]],
    ['/preview.css', ['text/css', read('preview.css')]],
    ['/symbol.svg', ['image/svg+xml', read('../simulator/symbol.svg')]],
    ['/terminal.ttf', ['font/ttf', read('../simulator/TascTerminal-Regular.ttf')]],
  ]);
  let last: ReturnType<typeof build> | undefined;
  let error = '';
  function rebuild() {
    try {
      const current = build(folder, { language });
      if ((current.required & featureMask(adapters.core)) !== current.required)
        throw Error('A required service is missing from this preview target');
      last = current;
      error = '';
    } catch (reason) {
      console.error(reason instanceof Error ? reason.message : reason);
      error = 'Build failed. Check the terminal and save to retry.';
    }
  }
  rebuild();
  const host = '127.0.0.1:' + port;
  const server = createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    response.setHeader('Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; base-uri 'none'; frame-ancestors 'none'");
    if (request.method !== 'GET' || request.headers.host !== host) return response.writeHead(403).end();
    const url = request.url!;
    if (url === '/build.json') {
      return response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        error, digest: last?.digest, id: last?.manifest.id, revision: last?.manifest.revision,
        writable: last?.manifest.permissions.includes('data.write'),
        enabled: last && featureMask(adapters.core) & (last.required | last.optional),
      }));
    }
    if (last && url === '/' + last.digest + '.wasm')
      return response.writeHead(200, { 'Content-Type': 'application/wasm' }).end(last.wasm);
    const asset = assets.get(url);
    if (!asset) return response.writeHead(404).end();
    response.writeHead(200, { 'Content-Type': asset[0] }).end(asset[1]);
  });
  let timer: NodeJS.Timeout | undefined;
  const watcher = watch(folder, (_, file) => {
    if (file && !['main.rs', 'main.go', 'ui.tsx', 'app.json', 'sqlite.json'].includes(file)) return;
    clearTimeout(timer);
    timer = setTimeout(rebuild, 120);
  });
  const stop = () => { clearTimeout(timer); watcher.close(); };
  server.once('close', stop);
  server.once('error', stop);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  console.log('Tasc UI preview · http://' + host + '/ · Save changes to rebuild');
  return server;
}
