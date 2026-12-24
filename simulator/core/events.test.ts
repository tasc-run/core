// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { adapters, featureMask } from '../../firmware/drivers/device.ts';
import { openTimer, releases, type Release } from './events.ts';

const bytes = (kind: Release) => Uint8Array.from(readFileSync(new URL(
  '../../firmware/apps/' + releases[kind].url.slice(3), import.meta.url))).buffer;
const key = 'tasc.app.timer.v1';
const note = 'tasc.core.note.v1';
const full = featureMask(adapters.core);
function session() {
  const values = new Map([[note, 'Keep this note']]);
  let writes = 0;
  let enabled = full;
  const store = {
    getItem: (id: string) => values.get(id) ?? null,
    setItem(id: string, value: string) { writes++; values.set(id, value); },
  };
  return {
    values, writes: () => writes, enable(mask: number) { enabled = mask; },
    open: (kind: Release, data = bytes(kind)) => openTimer(kind, data, store, () => enabled),
  };
}

for (const kind of ['rust', 'go'] as const) {
  test(kind + ' Timer saves only on consent, transitions and completion', async () => {
    const s = session(), timer = await s.open(kind);
    assert.equal(timer.send('previous').remaining, 900);
    assert.equal(s.writes(), 0);
    timer.access(true);
    timer.access(true);
    assert.equal(s.writes(), 1);
    timer.send('toggle');
    const before = s.writes();
    assert.equal(timer.send('tick', 5).remaining, 895);
    assert.equal(s.writes(), before);
    timer.send('suspend');
    const restart = await s.open(kind);
    assert.equal(restart.view().remaining, 895);
    assert.equal(restart.view().running, false);
    assert.ok(restart.view().writable);
    restart.send('toggle');
    restart.send('tick', 895);
    assert.equal((await s.open(kind)).view().remaining, 0);
    restart.access(false);
    restart.send('reset');
    assert.equal((await s.open(kind)).view().remaining, 0);
    assert.equal(s.values.get(note), 'Keep this note');
  });

  test(kind + ' Timer checks the release, required services and stale data', async () => {
    const s = session(), damaged = bytes(kind);
    new Uint8Array(damaged)[70] ^= 1;
    await assert.rejects(s.open(kind, damaged), /Unexpected Timer/);
    await assert.rejects(s.open(kind, bytes(kind === 'go' ? 'rust' : 'go')), /Unexpected Timer/);
    s.enable(full & ~featureMask(['timer']));
    await assert.rejects(s.open(kind), /requirements/);
    s.enable(full);
    const timer = await s.open(kind);
    timer.access(true);
    timer.send('toggle');
    s.enable(full & ~featureMask(['storage']));
    const before = s.writes();
    assert.throws(() => timer.send('tick', 1), /requirements/);
    const paused = timer.send('suspend');
    assert.ok(!paused.running && paused.error && paused.writable);
    assert.equal(s.writes(), before);
    s.enable(full);
    assert.equal(timer.send('reset').error, false);
    s.values.set(key, 'other tab');
    assert.throws(() => timer.send('next'), /not saved/);
    assert.equal(s.values.get(key), 'other tab');
    assert.equal(timer.view().writable, false);
  });
}

test('switching from Rust to Go preserves private data without transferring write access', async () => {
  const s = session(), first = await s.open('rust');
  first.access(true);
  first.send('previous');
  const second = await s.open('go');
  assert.equal(second.view().remaining, 900);
  assert.equal(second.view().writable, false);
  second.send('next');
  assert.equal((await s.open('go')).view().remaining, 900);
  second.access(true);
  assert.equal((await s.open('rust')).view().writable, false);
});
