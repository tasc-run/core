// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarReport, contactChunks, deviceReport, displayReport, finderReport, previewCommand, runtimeReport, serialDiagnostic, widgetReport } from './console.mjs';

test('calendar UART reports contain metadata only and constrain input to device ranges', () => {
  const valid = 'AGENDA 16 15 4 2 30000000 -720 0 3 1 1 0';
  assert.deepEqual(calendarReport(valid), { count: 16, slot: 15, mode: 4, due: 2, now: 30000000,
    offset: -720, manual: false, field: 3, editingManual: true, gps: true, error: false });
  for (const bad of [valid + ' private', valid.replace('16 ', '33 '), valid.replace('-720', '855')])
    assert.throws(() => calendarReport(bad));
  for (const line of [valid, 'cal-type Meeting', 'clk-type 20280229']) assert.equal(serialDiagnostic(line), false);
  assert.equal(runtimeReport(['RUNTIME 10 5 0 0000303f OK']).page, 'Calendar');
  assert.equal(runtimeReport(['RUNTIME 11 0 0 0000303f OK']).page, 'Clock');
});

test('the monitor decodes private Contacts frames without logging fields, clip data or pixels', () => {
  const frame = 'WIDGET contacts 0 3 write 3c463e4e454458424b 436f6e7461637473 2b313233 23303120416461';
  assert.equal(widgetReport(frame).ui.caption, '#01 Ada');
  for (const line of [frame, 'WIDGET mesh private', 'WIDGET pack private', 'WIDGET trail private', 'WIDGET find-me private', 'DEBUG TX 6162', 'BRIDGE TX 6162', 'BRIDGE FIX private', 'debug nmea private', 'bridge gps private', 'CLIP 2b313233', 'paste-416461', 'NOTE 416461', 'f'.repeat(60)])
    assert.equal(serialDiagnostic(line), false);
  for (const line of ['LAUNCHER Contacts', 'EVENT ERROR', 'SQLITE opens=1 writes=1'])
    assert.equal(serialDiagnostic(line), true);
});

test('long Contacts fields fit UART lines without partially accepting invalid edits', () => {
  const ui = {caption:'Phone / OK save', value:'_'};
  assert.deepEqual(contactChunks(ui, '+123456789012345'), ['+1234567','89012345']);
  assert.deepEqual(contactChunks({caption:'Name / OK next',value:'Ada'}, ' Lovelace'), [' Lovelac','e']);
  assert.throws(() => contactChunks(ui, '123456789x'), /Invalid Contacts/);
  assert.throws(() => contactChunks({...ui, value:'12345678'}, '123456789'), /Invalid Contacts/);
});

test('the monitor accepts one known device and a subset of its supported features', () => {
  const report = 'DEVICE 1 lilygo-t-deck-pro 00097fff 0000000f LILYGO T-Deck Pro';
  const profile = deviceReport(['Home', report]);
  assert.equal(profile.model, 'LILYGO T-Deck Pro');
  assert.deepEqual(profile.enabled, ['display', 'keyboard', 'touch', 'storage']);
  assert.ok(profile.supported.includes('gnss'));
  for (const lines of [[], [report, report], [report.replace('DEVICE 1', 'DEVICE 2')],
    [report.replace('Pro', 'Plus')], [report.replace('0000000f', '00008000')],
    [report.replace('00097fff', '00000aff')]]) {
    assert.throws(() => deviceReport(lines), /Invalid device/);
  }
});

test('Finder accepts one bounded state and only fixed phone replies', () => {
  assert.deepEqual(finderReport(['FINDER 147 0', 'LINK found']), { state: 147, mesh: false, blocked: false, result: 'found' });
  assert.ok(finderReport(['FINDER 19 0 1']).mesh);
  assert.throws(() => finderReport(['FINDER 0 0 1']));
  assert.throws(() => finderReport(['FINDER 19 1 1']));
  assert.equal(runtimeReport(['RUNTIME 12 1 0 0000303f OK']).page, 'Finder');
  assert.throws(() => runtimeReport(['RUNTIME 12 2 0 0000303f OK']));
  for (const lines of [[], ['FINDER 256 0'], ['FINDER 15 0'], ['FINDER 3 0'], ['FINDER 83 0'], ['FINDER 3 -1'], ['FINDER 1 0', 'FINDER 0 1'],
    ['FINDER 0 0', 'LINK found', 'LINK found'], ['FINDER 0 0', 'LINK secret']])
    assert.throws(() => finderReport(lines));
  for (const line of ['FINDER 1 0', 'LINK found', 'link-scan-1']) assert.equal(serialDiagnostic(line), false);
});

test('runtime report preserves focus, readiness and power without hiding failed persistence', () => {
  const line = 'RUNTIME 8 1 34 0000302f ERROR';
  assert.deepEqual(runtimeReport([line]), { page: 'Power', selection: 1, power: 34, ready: 0x302f, saved: false });
  for (const lines of [[], [line, line], [line.replace('34', '64')], [line.replace('302f', 'ffff')]])
    assert.throws(() => runtimeReport(lines), /Invalid runtime/);
});

test('display preferences come from one confirmed firmware report', () => {
  for (const size of [12, 14, 15, 17]) {
    for (const theme of ['system', 'light', 'dark']) {
      assert.deepEqual(displayReport(['Settings', '> Theme', 'DISPLAY ' + size + ' ' + theme + ' OK']),
        { size, theme, saved: true });
    }
  }
  assert.deepEqual(displayReport(['DISPLAY 14 dark ERROR']), { size: 14, theme: 'dark', saved: false });
  for (const lines of [[], ['DISPLAY 15 dark OK', 'DISPLAY 15 light OK'], ['DISPLAY 16 system OK'],
    ['DISPLAY 12 auto OK'], ['DISPLAY 15 light'], ['DISPLAY 17 dark OK extra']]) {
    assert.throws(() => displayReport(lines), /Invalid display report/);
  }
});

test('system previews send only a supported size, without accepting partial drafts', () => {
  for (const size of [12, 14, 15, 17]) assert.equal(previewCommand({ size }), 'ui ' + size);
  for (const payload of [{}, { size: 13 }, { size: '12' }, { size: '12\nhome' }, { size: 15, text: '' },
    { size: 12, start: 0 }, { size: 17, other: true }, { size: undefined }]) {
    assert.throws(() => previewCommand(payload), { code: 'INVALID_PREVIEW' });
  }
});

test('Notes preview sends UTF-8 bytes and byte offsets without embedding raw commands', () => {
  assert.equal(previewCommand({ text: '', start: 0, end: 0 }), 'ui 15 0 0 -');
  assert.equal(previewCommand({ text: 'è\nreboot', start: 2, end: 3 }), 'ui 15 2 3 c3a80a7265626f6f74');
  assert.equal(previewCommand({ text: '🌍'.repeat(128), start: 0, end: 512 }), 'ui 15 0 512 ' + 'f09f8c8d'.repeat(128));
});

test('Notes preview accepts only the supported numeric sizes', () => {
  const draft = { text: 'a', start: 0, end: 1 };
  for (const size of [12, 14, 15, 17]) {
    assert.equal(previewCommand({ ...draft, size }), 'ui ' + size + ' 0 1 61');
  }
  for (const size of [null, 0, 13, 16, 18, '15', 15.1, [12]]) {
    assert.throws(() => previewCommand({ ...draft, size }), { code: 'INVALID_PREVIEW' });
  }
});

test('Notes preview rejects invalid text, unsupported lengths and split selections', () => {
  const invalid = [null, [], {}, { text: false, start: 0, end: 0 },
    ...['è'.repeat(257), 'a'.repeat(513), 'a\0b', '\r', '\u009f', '\ud800'].map(text => ({ text, start: 0, end: 0 })),
    ...[[0, 1], [1, 2], [2, 0], [0, 3], [-1, 2], ['0', 2], [0.5, 2]].map(([start, end]) => ({ text: 'è', start, end })),
  ];
  for (const draft of invalid) assert.throws(() => previewCommand(draft), { code: 'INVALID_PREVIEW' });
});

test('UART grid reports reject unreadable text, repeated bindings and invalid focus', () => {
  const frame = 'WIDGET sample 1 2 read 3132 417070 3432 -';
  assert.deepEqual(widgetReport(frame).ui, {
    title: 'App', value: '42', caption: '', focus: 1, columns: 2, actions: '12',
  });
  for (const bad of [frame.replace('1 2', '2 2'), frame.replace('3132', '3131'),
    frame.replace('3432', '0001'), frame.replace('3432', '3')]) assert.throws(() => widgetReport(bad));
});
