// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parsePackage } from '../firmware/apps/package.ts';
import { install } from './install.ts';
import { compileUI } from './tsx.ts';

const read = (file: string) => readFileSync(new URL(file, import.meta.url));
const template = read('starter/ui.tsx').toString();
const calculator = read('../examples/calculator/dist/calculator.tasc');
const upgrade = read('../examples/calculator/dist/calculator-go.tasc');

test('TSX produces a fixed zero-padded TUI1 layout with ASCII actions', () => {
  const ui = compileUI('export default (\n' + template + ');');
  assert.equal(ui.length, 144);
  assert.equal(ui.subarray(0, 4).toString(), 'TUI1');
  assert.deepEqual([...ui.subarray(4, 8)], [3, 3, 0, 0]);
  assert.equal(ui.subarray(8, 15).toString(), 'Counter');
  assert.ok(ui.subarray(15, 24).every(b => b === 0));
  assert.deepEqual([...ui.subarray(36, 42)], [43, 1, 43, 0, 0, 0]);
  assert.ok(ui.subarray(42).every(b => b === 0));
  assert.equal(compileUI(template.replace('>-<', '>&lt;<'))[26], 60);
});

test('reject invalid dimensions, repeated actions, overflow and executable TSX', () => {
  const rows = '<Button action="A">A</Button>'.repeat(2);
  for (const bad of [
    template.replace('{3}', '{0}'), template.replace('{3}', '{4}'),
    template.replace('Counter', '0123456789abcdef'), template.replace('Counter', '🧮'),
    template.replace('action="+"', 'action="-"'), template.replace('action="+"', 'action=" "'),
    template.replace('>C<', '>CCCC<'), template.replace('>C<', '>{code()}<'),
    template.replace('bind="value"', 'bind="unknown"'), template.replace('</Grid>', rows + '</Grid>'),
    template + 'console.log("unexpected")', template.replace('{3}', '{1}').replace('</Grid>',
      ['a', 'b', 'c'].map(key => '<Button action="' + key + '">1</Button>').join('') + '</Grid>'),
  ]) assert.throws(() => compileUI(bad));
});

test('create both standalone projects, refuse existing directories and path traversal', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'tasc-create-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const cli = (name: string, language: string) => spawnSync(process.execPath, [
    fileURLToPath(new URL('cli.ts', import.meta.url)), 'create', name, '--language', language,
  ], { cwd, encoding: 'utf8' });
  for (const [language, file] of [['rust', 'main.rs'], ['go', 'main.go']]) {
    const name = 'example-' + language;
    const project = cli(name, language);
    assert.equal(project.status, 0, project.stderr);
    assert.equal(JSON.parse(readFileSync(join(cwd, name, 'app.json'), 'utf8')).id, name);
    assert.deepEqual(readFileSync(join(cwd, name, file)), read('starter/' + file));
    assert.deepEqual(readFileSync(join(cwd, name, 'ui.tsx')), read('starter/ui.tsx'));
    assert.notEqual(cli(name, language).status, 0);
  }
  assert.notEqual(cli('../outside', 'rust').status, 0);
  assert.notEqual(cli('unknown', 'js').status, 0);
});

test('monitor installation inspects the exact bytes before install or update and rejects stale revisions', async t => {
  let installed = 0;
  let mode = '';
  const calls: string[] = [];
  const apps = () => installed ? [{ id: 'calculator', revision: installed, events: true }] : [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    assert.equal(init.redirect, 'error');
    assert.equal(init.method, 'POST');
    assert.equal(headers.get('X-Tasc-Console'), '1');
    assert.equal(headers.get('Origin'), 'http://127.0.0.1:4188');
    assert.ok(url.startsWith('http://127.0.0.1:4188/input/'));
    const action = url.split('/').pop()!;
    calls.push(action);
    if (action === 'frame') return Response.json({
      revision: 'session', apps: apps(), device: { enabled: mode === 'missing' ? [] : ['display', 'storage'] },
    });
    assert.equal(headers.get('X-Tasc-Revision'), 'session');
    const { manifest: { id, revision }, digest } = parsePackage(init.body as Uint8Array);
    if (action === 'inspect') return Response.json({ id, revision, digest: mode === 'tamper' ? 'changed' : digest, events: true });
    assert.equal(headers.get('X-Tasc-Digest'), digest);
    assert.equal(action, installed ? 'update' : 'install');
    if (mode === 'stale') return new Response(null, { status: 412 });
    installed = revision;
    return Response.json({ apps: apps(), revision: 'new', event: { id, access: 'read' } });
  });
  await assert.rejects(install(read('../firmware/apps/timer.tasc'), 4188), /Tasc UI/);
  assert.deepEqual(calls, []);
  mode = 'missing';
  await assert.rejects(install(calculator, 4188), /Missing device features/);
  mode = 'tamper';
  await assert.rejects(install(calculator, 4188), /differs/);
  assert.deepEqual(calls.splice(0), ['frame', 'frame', 'inspect']);
  mode = 'stale';
  await assert.rejects(install(calculator, 4188), /Monitor changed/);
  assert.deepEqual(calls.splice(0), ['frame', 'inspect', 'install']);
  mode = '';
  await install(calculator, 4188);
  await assert.rejects(install(calculator, 4188), /newer compatible revision/);
  await install(upgrade, 4188);
  assert.deepEqual(calls, ['frame', 'inspect', 'install', 'frame', 'frame', 'inspect', 'update']);
  assert.equal(installed, parsePackage(upgrade).manifest.revision);
});

test('service install verifies the selected event package on the Organizer page', async t => {
  const pkg = read('../examples/calendar/dist/calendar.tasc');
  const { manifest: { id, revision }, digest } = parsePackage(pkg);
  const event = { id, access: 'read' };
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    switch (url.split('/').pop()) {
      case 'frame': return Response.json({ revision: 'old', apps: [], device: { enabled: ['display', 'storage'] } });
      case 'inspect': return Response.json({ id, revision, digest, events: true });
      case 'install': return Response.json({
        revision: 'new', runtime: { page: 'Calendar' }, apps: [{ id, revision, events: true }], event,
      });
      default: throw Error('Unexpected request');
    }
  });
  await install(pkg, 4188);
  event.id = 'other';
  await assert.rejects(install(pkg, 4188), /Unconfirmed/);
  event.id = id;
  event.access = 'write';
  await assert.rejects(install(pkg, 4188), /Unconfirmed/);
});
