import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { stripTypeScriptTypes } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolveTheme, type Mode } from '../src/theme.ts';
import metrics from '../src/ui/components.json' with { type: 'json' };
import { board, describeDisplay } from '../firmware/drivers/device.ts';

// Serve only the prototype and its public assets, even when Core is mounted in full.
const files = ['media.ts', 'secure.ts', 'devices.ts', 'core/protected.ts', 'core/protected-panel.ts', 'core/cartridge.ts', 'core/cartridge-panel.ts', 'index.html', 'style.css', 'cartridge.css', 'app.ts', 'lab.ts', 'core/calendar.ts', 'core/organizer.ts', 'wasm/organizer.wasm', 'core/clock.ts', 'core/events.ts', 'core/query.ts', 'core/widgets.ts', 'model.ts', 'keyboard.ts', 'wordmark.svg', 'symbol.svg', 'profile.ts',
  'wasm/sqlite.ts', 'wasm/sqlite.wasm',
  'core/index.html', 'input.ts', 'finder.ts', 'find-panel.ts', 'find-network.ts', 'find-link.ts', 'find-gateway.ts', 'widget-input.ts', 'core/peripherals.ts', 'core/power.ts', 'wasm/panel.ts', 'wasm/panel.wasm', 'core/timer.css', 'core/screen.ts', 'core/display.ts', 'core/scale.ts', 'caret.ts', 'wasm/ui.ts', 'wasm/ui.wasm', 'wasm/driver.ts', 'wasm/rust.wasm', 'wasm/tinygo.wasm'];

function palette(mode: Mode) {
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

// Export the same allowlist for the public snapshot and the loopback server.
export function simulatorAssets() {
  const assets = new Map<string, [string, string | Buffer]>([['/tokens.css', ['text/css', tokens()]]]);
  // Serve only the selected driver description, never the firmware tree.
  const driver = readFileSync(new URL('../firmware/drivers/device.ts', import.meta.url), 'utf8');
  for (const file of ['timer.tasc', 'timer-go.tasc']) {
    assets.set('/' + file, ['application/octet-stream', readFileSync(new URL('../firmware/apps/' + file, import.meta.url))]);
  }
  for (const app of ['calendar', 'clock', 'tasks']) {
    const file = app + '.tasc';
    assets.set('/' + file, ['application/octet-stream', readFileSync(new URL('../examples/' + app + '/dist/' + file, import.meta.url))]);
  }
  for (const app of ['calculator', 'ledger', 'contacts', 'secure-note', 'units', 'pack', 'mesh', 'trail', 'find-me']) {
    for (const file of app === 'find-me' ? ['find-me.tasc'] : [app + '.tasc', app + '-go.tasc']) {
      assets.set('/' + file, ['application/octet-stream', readFileSync(new URL('../examples/' + app + '/dist/' + file, import.meta.url))]);
    }
  }
  assets.set('/device.ts', ['text/javascript', stripTypeScriptTypes(driver)]);
  assets.set('/TascTerminal-Regular.ttf', ['font/ttf', readFileSync(new URL('./TascTerminal-Regular.ttf', import.meta.url))]);
  for (const file of files) {
    const route = '/' + file.replace(/index\.html$/, '');
    const source = readFileSync(new URL(file, import.meta.url));
    if (file.endsWith('.wasm')) assets.set(route, ['application/wasm', source]);
    else if (file.endsWith('.ts')) assets.set(route, ['text/javascript',
      stripTypeScriptTypes(source.toString()).replace(/'(?:\.\.\/)+firmware\/drivers\/device\.ts'/g,
        file.startsWith('core/') ? "'../device.ts'" : "'./device.ts'")]);
    else if (file.endsWith('.html')) {
      const { width, height, pitch, model } = board.display;
      const { panel, touch, palette, output, refresh } = describeDisplay(board);
      assets.set(route, ['text/html', source.toString().replaceAll('{{model}}', board.model)
        .replace('{{panelModel}}', model).replace('{{touch}}', touch)
        .replace('{{palette}}', palette).replace('{{output}}', output).replace('{{refresh}}', refresh)
        .replace('{{panel}}', panel).replace('{{pitch}}', String(pitch))
        .replace('{{width}}', (width * pitch).toFixed(2)).replace('{{height}}', (height * pitch).toFixed(2))
        .replace('{{ppi}}', String(Math.round(25.4 / pitch)))]);
    }
    else assets.set(route, [file.endsWith('.css') ? 'text/css' : 'image/svg+xml', source.toString()]);
  }
  return assets;
}

export function createSimulator() {
  const assets = simulatorAssets();
  return createServer((request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const path = request.url?.split('?')[0] ?? '';
    const policy = path.startsWith('/core/') ? "script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'" : "connect-src 'none'";
    response.setHeader('Content-Security-Policy', "default-src 'self'; " + policy + "; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    response.setHeader('Cache-Control', 'no-store');
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    if (path === '/core') return response.writeHead(308, { Location: '/core/' }).end();
    const asset = assets.get(path);
    if (!asset) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': asset[0].startsWith('text/') ? asset[0] + '; charset=utf-8' : asset[0] }).end(asset[1]);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT ?? 4177);
  const server = createSimulator();
  server.listen(port, host, () => {
    const address = server.address();
    if (address && typeof address !== 'string') console.log(`Tasc simulator at http://${host}:${address.port}/`);
  });
}
