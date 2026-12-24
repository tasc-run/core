import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { resolveTheme } from '../src/theme.mjs';
import metrics from '../src/ui/components.json' with { type: 'json' };

// Serve only the prototype and its public assets, even when Core is mounted in full.
const files = new Map([
  ['/', 'text/html'], ['/style.css', 'text/css'], ['/app.mjs', 'text/javascript'],
  ['/model.mjs', 'text/javascript'], ['/wordmark.svg', 'image/svg+xml'], ['/symbol.svg', 'image/svg+xml'],
]);

function palette(mode) {
  const { canvas, foreground, accent } = resolveTheme(mode);
  const { muted, line, focus } = metrics.states[mode];
  return `color-scheme:${mode};--paper:${canvas};--ink:${foreground};--accent:${accent};--muted:${muted};--line:${line};--focus:${focus};`;
}

function tokens() {
  const { font, control, focus, select } = metrics;
  return `:root {
    --face:${font};--control:${control.height}px;--radius:${control.radius}px;
    --inset:${control.inset}px;--chevron:${select.arrowInset}px;
    --ring:${focus.width}px;--offset:${focus.offset}px;
    ${palette('light')}
  }
  :root[data-theme="dark"] {${palette('dark')}}
  @media (prefers-color-scheme: dark) {
    :root[data-theme="system"] {${palette('dark')}}
  }`;
}

export function createSimulator() {
  const assets = new Map([['/tokens.css', ['text/css', tokens()]]]);
  for (const [route, type] of files) {
    const file = route === '/' ? 'index.html' : route.slice(1);
    assets.set(route, [type, readFileSync(new URL(file, import.meta.url))]);
  }
  return createServer((request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    response.setHeader('Cache-Control', 'no-store');
    if (!['GET', 'HEAD'].includes(request.method)) {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    const asset = assets.get(request.url.split('?')[0]);
    if (!asset) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': asset[0] + '; charset=utf-8' }).end(asset[1]);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT ?? 4177);
  const server = createSimulator();
  server.listen(port, host, () => {
    console.log(`Tasc simulator at http://${host}:${server.address().port}/`);
  });
}
