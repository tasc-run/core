// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compileScreens } from '../src/ui/screens.ts';

const views = readFileSync(new URL('../src/ui/screens.tsx', import.meta.url), 'utf8');
const header = readFileSync(new URL('../firmware/main/ui_screens.h', import.meta.url), 'utf8');
const screen = (body: string) => 'export const Sample = (ok: boolean) => (<Screen>' + body + '</Screen>);';

test('firmware and browser use the current Tasc UI system templates', () => {
  assert.equal(compileScreens(views), header, 'Run node src/ui/screens.ts to regenerate the header');
  const native = readFileSync(new URL('../firmware/main/ui.c', import.meta.url), 'utf8');
  assert.match(native, /#include "ui_screens.h"/);
  for (const [, name] of views.matchAll(/export const (\w+)/g)) {
    assert.ok(native.includes('view_' + name + '('), 'Unused template ' + name);
  }
});

test('layout keeps the space of hidden actions and binds the remaining controls in order', () => {
  const view = screen(`<Grid box="0 20 240 44" columns={3} gap={3}>
    <Button when={!ok} label="Back" />
    <Space />
    <Button label="Save" primary={true} enabled={ok} />
  </Grid>`);
  const result = compileScreens(view);
  assert.match(result, /if \(!ok\) ui_button\(layout, ui_grid\(TascBounds, 3, 1, 3, 0\), "Back", false, true\)/);
  assert.match(result, /ui_button\(layout, ui_grid\(TascBounds, 3, 1, 3, 2\), "Save", true, ok\)/);
  assert.equal(compileScreens(view.replace('Save', 'Apply')), result.replace('Save', 'Apply'));
});

test('rejects executable expressions, bad layouts and unknown component bindings', () => {
  for (const body of [
    '<Toolbar label="A" when="false" />', '<Toolbar label={ok} />',
    '<Button box="1 1 32 40" label="A" enabled="false" />',
    '<Button box="240 0 1 1" label="B" />',
    '<Toolbar label={run()} />', '<Toolbar label={x.y} />', '<Toolbar label={missing} />',
    '<Toolbar label="A" label="B" />', '<Toolbar label="A" typo={true} />',
    '<Toolbar label="A"></Field>', '<Unknown />', '<List focus={0}><Button label="A" /></List>',
    '<Grid columns={2} box="0 0 240 70"><Button label="A" /></Grid>',
    '<Dialog box="0 0 10" title="Error" message="Try again" />',
    '<Text box="0 0 240 24" value="OK" face="huge" align="center" />',
  ]) assert.throws(() => compileScreens(screen(body)), Error, body);
  const view = screen('<Toolbar label="Hi" />');
  assert.throws(() => compileScreens(view + view), /Duplicate screen/);
  assert.throws(() => compileScreens(view + 'run()'), /Invalid screen syntax/);
});

test('layout bindings cannot shadow generated bounds or address past the three sheet actions', () => {
  const view = (keys: string) => 'export const SheetView = (area: Rect, lines: Sheet) => (' +
    '<Screen><Grid box={area} columns={1}>' + keys + '</Grid></Screen>);';
  const key = '<SheetKey lines={lines} />';
  assert.match(compileScreens(view(key.repeat(3))), /UiRect TascBounds = area;/);
  assert.throws(() => compileScreens(view(key.repeat(4))), /three action cells/);
  assert.throws(() => compileScreens(view('<SheetKey lines={lines} index={3} />')), /unexpected index/);
});
