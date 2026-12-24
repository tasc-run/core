import metrics from '../src/ui/components.json' with { type: 'json' };
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { renderCartridge } from '../src/cartridge-view.ts';
import { resolveTheme } from '../src/theme.ts';

const manifest = { format: 'tasc.cartridge.v0', id: 'field-notes', applications: ['notes', 'clock'] };

test('system follows the host, falling back to light when unavailable', () => {
  assert.deepEqual(resolveTheme(), resolveTheme('light'));
  assert.deepEqual(resolveTheme('system', 'unknown'), resolveTheme('light'));
  assert.deepEqual(resolveTheme('system', 'dark'), resolveTheme('dark'));
  assert.deepEqual(resolveTheme('system', 'light'), resolveTheme('light'));
  assert.throws(() => resolveTheme('automatic'), /Expected/);
});

test('explicit choices take precedence over the host', () => {
  assert.equal(resolveTheme('light', 'dark').mode, 'light');
  assert.equal(resolveTheme('dark', 'light').mode, 'dark');
});

function luminance(hex: string) {
  const pairs = hex.slice(1).match(/../g);
  assert.equal(pairs?.length, 3);
  assert.ok(pairs);
  const [r, g, b] = pairs.map(pair => {
    const channel = parseInt(pair, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

for (const mode of ['light', 'dark']) {
  test(mode + ' preview matches the example and meets AA text contrast', () => {
    const { foreground, canvas, accent } = resolveTheme(mode);
    const [low, high] = [foreground, canvas].map(luminance).sort((a, b) => a - b);
    assert.ok((high + 0.05) / (low + 0.05) >= 4.5);
    const svg = renderCartridge(manifest, mode);
    assert.equal(svg, readFileSync(new URL('../docs/field-notes-' + mode + '.svg', import.meta.url), 'utf8'));
    assert.doesNotMatch(svg, /[ \t]+$/m);
    assert.ok(svg.includes('font-family="' + metrics.font + '"'));
    assert.match(svg, /font-family="monospace"[^>]*>CARTRIDGE</);
    assert.equal(svg.split(accent).length, 2);
    assert.ok(svg.includes('fill="' + accent + '" aria-hidden="true"'));
    assert.ok(svg.indexOf('>notes<') < svg.indexOf('>clock<'));
  });
}

test('invalid IDs never become SVG markup', () => {
  assert.throws(() => renderCartridge({ ...manifest, id: '<text>' }), /Invalid/);
  assert.throws(() => renderCartridge({ ...manifest, applications: ['a&b'] }), /Invalid/);
});
