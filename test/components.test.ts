import arrows from '../src/ui/arrows.json' with { type: 'json' };
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { renderComponents } from '../src/ui/components.ts';
import metrics from '../src/ui/components.json' with { type: 'json' };
import { resolveTheme } from '../src/theme.ts';

for (const mode of ['light', 'dark'] as const) {
  test(mode + ' component sheet reproduces the portable control geometry', () => {
    const svg = renderComponents(mode);
    const theme = resolveTheme(mode);
    assert.equal(svg, readFileSync(new URL('../docs/components-' + mode + '.svg', import.meta.url), 'utf8'));
    assert.ok(svg.includes('viewBox="0 0 320 344"'));
    assert.ok(svg.includes('M272 79.5l5 5 5 -5'));
    assert.ok(svg.includes('width="212" height="44" rx="3" fill="' + theme.foreground + '"'));
    assert.ok(svg.includes('stroke="' + metrics.states[mode].focus + '"'));
    assert.ok(svg.includes('>✓</text>'));
    assert.doesNotMatch(svg, /[↗→]/u);
    assert.equal(svg.split(arrows.external).length - 1, 2);
    assert.equal(svg.split(arrows.forward).length - 1, 1);
    assert.equal(svg.split(theme.accent).length, 2);
  });
}

test('removing focus and selection keeps the list and button', () => {
  const svg = renderComponents('light', { focused: false, selected: false });
  assert.doesNotMatch(svg, /focused|selected|✓|#a72a00/);
  assert.match(svg, /Try the experiment/);
  assert.match(svg, />Core</);
  assert.match(svg, />Specs</);
});

test('optional controls never emit whitespace-only lines', () => {
  for (const focused of [true, false]) {
    for (const selected of [true, false]) {
      assert.doesNotMatch(renderComponents('light', { focused, selected }), /[ \t]+$/m);
    }
  }
});
