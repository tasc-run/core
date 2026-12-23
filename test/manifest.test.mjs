import assert from 'node:assert/strict';
import test from 'node:test';
import { accepts } from '../src/manifest.mjs';

const valid = { format: 'tasc.cartridge.v0', id: 'field-notes', applications: ['notes', 'clock'] };

test('only the draft shape is recognized', () => {
  assert.ok(accepts(valid));
  for (const value of [null, [], {}, { ...valid, path: 'a' }, { ...valid, format: 'v1' }]) {
    assert.equal(accepts(value), false);
  }
});

test('both kinds of ID follow the same grammar', () => {
  for (const id of ['', 5, 'a/b', 'a--b', 'a-', '1b', 'A', 'a\n', 'x'.repeat(33)]) {
    assert.equal(accepts({ ...valid, id }), false);
    assert.equal(accepts({ ...valid, applications: [id] }), false);
  }
  assert.ok(accepts({ ...valid, id: 'x'.repeat(32), applications: ['a-1'] }));
});

test('application IDs form an ordered, bounded set', () => {
  const ids = Array.from({ length: 16 }, (_, index) => 'app-' + index);
  assert.ok(accepts({ ...valid, applications: ids }));
  for (const applications of [null, 'notes', [], ['a', 'a'], [...ids, 'next']]) {
    assert.equal(accepts({ ...valid, applications }), false);
  }
});
