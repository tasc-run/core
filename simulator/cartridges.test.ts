// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { renderCartridges } from './cartridges.ts';

const source = readFileSync(new URL('./cartridges.tsx', import.meta.url), 'utf8');
const page = readFileSync(new URL('./index.html', import.meta.url), 'utf8');

test('Cartridges TSX reproduces the checked-in display with the bindings used by app.ts', () => {
  const result = renderCartridges(source, page);
  assert.equal(result, page, 'Run node simulator/cartridges.ts after changing the display');
  const display = result.slice(result.indexOf('<div id="screen"'), result.indexOf('<div id="keyboard"'));
  assert.deepEqual([...display.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => id), [
    'screen', 'splash', 'running', 'back', 'page', 'home', 'menu', 'notes', 'note', 'saved',
    'clock', 'wall', 'date', 'zone', 'timer', 'remaining', 'minutes', 'toggle', 'reset',
    'settings', 'appearance', 'device-size', 'size-status', 'restart', 'active', 'time',
  ]);
});

test('TSX labels update the intended control and leave the simulator shell untouched', () => {
  const edited = source.replace('label="Start"', 'label="Go <now> & wait"');
  assert.equal(renderCartridges(edited, page), page.replace('>Start</button>', '>Go &lt;now&gt; &amp; wait</button>'));
  assert.throws(() => renderCartridges(source, page.replace('id="screen"', 'id="other"')), /locate cartridge display/);
});

test('the cartridge HTML renderer rejects unsupported components, expressions and invalid controls', () => {
  for (const [from, to] of [
    ['<Toolbar', '<Script'],
    ['label="Start"', 'label={code}'],
    ['<Button ', '<Button onclick="run" '],
    ['<Grid>', '<Grid><Time bind="clock" />'],
    ['<Toolbar label="Home" />', '<Toolbar label="Home"><List bind="menu" /></Toolbar>'],
  ]) assert.throws(() => renderCartridges(source.replace(from, to), page), Error, to);
});
