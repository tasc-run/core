// SPDX-License-Identifier: MPL-2.0
// Compile trusted Tasc UI screens to freestanding C. As in sdk/tsx.ts, the input
// is a closed, static TSX subset. No project code or expressions are executed.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseViews, type Element } from './parse.ts';

const types = new Map(Object.entries({
  string: 'const char *', boolean: 'bool ', number: 'unsigned ', Rect: 'UiRect ', Features: 'const FeatureRow *',
  Keypad: 'const WidgetLayout *', Sheet: 'const char *',
}));

export function compileScreens(source: string) {
  const output = ['// SPDX-License-Identifier: MPL-2.0', '// Generated from src/ui/screens.tsx by node src/ui/screens.ts.'];
  for (const { name, args, root } of parseViews(source)) {
    const bindings = new Map<string, string>();
    const params = ['const Layout *layout'];
    for (const arg of args.trim() ? args.split(',') : []) {
      const [, id, type] = arg.trim().match(/^([a-z]\w*):\s*(\w+)$/) ?? [];
      if (!types.has(type) || bindings.has(id) || id === 'layout') throw Error('Invalid parameter ' + arg);
      bindings.set(id, type);
      params.push(types.get(type)! + id);
    }
    output.push('', 'static void view_' + name + '(' + params.join(', ') + ')', '{');
    const write = (value: string) => output.push('    ' + value);
    for (const child of root.children) emit(child, bindings, write);
    output.push('}');
  }
  return output.join('\n') + '\n';
}

// Named slots follow the selected text size and the panel touch geometry.
const slots = new Map(Object.entries({
  primary: '(UiRect){12, layout->button, 130, 310 - layout->button}',
  secondary: '(UiRect){150, layout->button, 78, 310 - layout->button}',
  menu: 'menu_area(layout)',
  progress: '(UiRect){12, 148, TEXT_WIDTH, UI_PROGRESS_HEIGHT}',
  caption: '(UiRect){12, layout->header + 2, TEXT_WIDTH, 20}',
  value: '(UiRect){12, layout->header + 21, TEXT_WIDTH, 28}',
  keys: '(UiRect){10, layout->header + 52, 220, 262 - layout->header}',
}));

function emit(node: Element, bindings: Map<string, string>, write: (line: string) => void, cell?: string, index = 0) {
  const { tag, props, children } = node;
  const fail = (why: string): never => { throw Error(tag + ': ' + why); };
  function get(key: string, type = 'string', fallback?: string): string {
    const raw = props.get(key);
    if (!raw) return fallback ?? fail('missing ' + key);
    props.delete(key);
    if (raw.startsWith('"')) {
      if (type !== 'string') fail('expected ' + type + ' for ' + key);
      return raw.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
    }
    const id = raw.slice(1, -1);
    const kind = /^(true|false)$/.test(id) ? 'boolean'
      : /^(0|[1-9]\d*)$/.test(id) ? 'number' : bindings.get(id.replace(/^!/, ''));
    if (!kind) fail('unknown binding ' + id);
    if (kind !== type || (id.startsWith('!') && type !== 'boolean')) fail('expected ' + type + ' for ' + key);
    return id;
  }
  const bool = (key: string, fallback?: string) => get(key, 'boolean', fallback);
  const num = (key: string, fallback?: string) => get(key, 'number', fallback);
  const done = () => { if (props.size) fail('unexpected ' + [...props.keys()].join(', ')); };
  const when = bool('when', '');
  const print = (line: string) => write(when ? 'if (' + when + ') ' + line : line);
  const box = () => {
    if (cell) return cell;
    const area = get('box', props.get('box')?.startsWith('"') ? 'string' : 'Rect');
    if (!area.startsWith('"')) return area;
    const slot = slots.get(area.slice(1, -1));
    if (slot) return slot;
    if (!/^"\d+ \d+ \d+ \d+"$/.test(area)) fail('expected x y width height');
    const [x, y, w, h] = area.slice(1, -1).split(' ').map(Number);
    if (w < 1 || h < 1 || x + w > 240 || y + h > 320) fail('outside 240 x 320 panel');
    return '(UiRect){' + [x, y, w, h].join(', ') + '}';
  };
  const label = () => {
    const en = get('label');
    return props.has('it') ? 'italian ? ' + get('it') + ' : ' + en : en;
  };
  const focused = () => num('focus') + ' == ' + index;
  const call = (fn: string, ...args: string[]) => print(fn + '(' + args.join(', ') + ');');
  const control = (fn: string, ...args: string[]) => call(fn, 'layout', ...args);
  const choose = (key: string, allowed: string[]) => {
    const raw = get(key);
    const value = raw.slice(1, -1);
    return raw[0] === '"' && allowed.includes(value) ? value : fail('invalid ' + key);
  };
  if (tag === 'Stack' || tag === 'Grid') {
    if (cell) fail('nested layouts are unsupported');
    const area = box();
    const menu = props.get('gap') === '"menu"';
    if (menu) props.delete('gap');
    const gap = menu ? 'layout->menu_step - layout->menu_height' : num('gap', '0');
    const columns = tag === 'Grid' ? Number(num('columns')) : 1;
    const inset = num('inset', '0'), vertical = num('verticalInset', '0');
    if (!children.length || !Number.isInteger(columns) || columns < 1 || children.length % columns)
      fail('expected complete rows');
    write((when ? 'if (' + when + ') ' : '') + '{');
    write('    UiRect TascBounds = ' + area + ';');
    children.forEach((child, i) => {
      let rect = tag === 'Stack' ? 'ui_stack(TascBounds, ' + [children.length, gap, i].join(', ') + ')'
        : 'ui_grid(TascBounds, ' + [columns, children.length / columns, gap, i].join(', ') + ')';
      if (inset !== '0' || vertical !== '0') rect = 'inset_cell(' + [rect, inset, vertical].join(', ') + ')';
      emit(child, bindings, line => write('    ' + line), rect, i);
    });
    write('}');
  } else if (tag === 'List') {
    if (!children.length || children.some(c => c.tag !== 'Item' || c.children.length || !c.props.has('label') ||
      [...c.props.keys()].some(k => k !== 'label' && k !== 'it'))) fail('expected labeled items');
    const items: string[] = [];
    for (const item of children) emit(item, bindings, line => items.push(line), 'item');
    control('menu_list', '(const char *[]){' + items.join(', ') + '}', String(items.length), num('focus'));
  } else {
    if (children.length) fail('unexpected children');
    switch (tag) {
      case 'Item': if (cell !== 'item') fail('expected List'); write(label()); break;
      case 'Space': if (!cell) fail('expected a layout'); break;
      case 'Wordmark': control('splash_mark'); break;
      case 'Toolbar': control('toolbar', label(), bool('navigation', 'true')); break;
      case 'Footer': control('system_footer', get('left'), get('right')); break;
      case 'Field': control('field', num('row'), label(), get('value')); break;
      case 'Select': control('ui_select', box(), label(), get('value'), focused()); break;
      case 'Toggle': control('ui_toggle', box(), label(), bool('checked'), get('on'), get('off'), focused()); break;
      case 'LinkRow': control('navigation_row', box(), label(), focused()); break;
      case 'InputRow': control('input_row', box(), label(), get('value'), bool('locked'), focused()); break;
      case 'Stepper': control('stepper', box(), get('value'), focused()); break;
      case 'FeatureList': control('feature_list', get('below', 'Rect'), get('items', 'Features'), num('supported'), num('ready'), num('enabled')); break;
      case 'Battery': control('battery_row', box(), num('percent'), bool('charging')); break;
      case 'Button': control('ui_button', box(), label(), bool('primary', 'false'), bool('enabled', 'true')); break;
      case 'Dialog': control('ui_dialog', box(), get('title'), get('message')); break;
      case 'Input': control('ui_input_field', get('text'), num('start'), num('end'), num('flags')); break;
      case 'StatusBar': control('status_bar', get('left'), get('right')); break;
      case 'Text':
        call('ui_text', box(), get('value'), 'layout->' + choose('face', ['caption', 'body', 'title']),
          'UI_' + choose('align', ['left', 'center', 'right']).toUpperCase(), props.has('inverse') ? '!' + bool('inverse') : 'true'); break;
      case 'Progress': call('ui_progress', box(), num('value'), num('max')); break;
      case 'CenteredLabel': control('centered_label', num('top'), get('value')); break;
      case 'Countdown': control('countdown', num('seconds')); break;
      case 'Preset': control('preset_label', num('center'), get('value'), bool('editable')); break;
      case 'Rule': {
        const y = props.has('below') ? get('below', 'Rect') : '';
        call('rectangle', '12', y ? y + '.y + ' + y + '.h' : num('y'), 'TEXT_WIDTH', '1', 'true');
        break;
      }
      case 'Caption': control('centered_caption', num('center'), get('value')); break;
      case 'AppTitle': control('app_title', label()); break;
      case 'Readout': control('readout', box(), get('value')); break;
      case 'Keypad': control('keypad', box(), get('keys', 'Keypad'), num('focus')); break;
      case 'SheetTitle': control('sheet_title', get('lines', 'Sheet')); break;
      case 'SheetRows': control('sheet_rows', get('lines', 'Sheet')); break;
      case 'SheetKey':
        if (!cell || index > 2) fail('expected one of three action cells');
        control('sheet_key', box(), get('lines', 'Sheet'), String(index), bool('primary', 'false'));
        break;
      case 'EditField': control('edit_field', box(), get('value'), focused()); break;
      case 'DateFields': control('date_fields', box(), get('date'), get('time'), num('mode')); break;
      case 'AlarmField': control('alarm_field', box(), get('value'), num('mode'), bool('due')); break;
      case 'Bell': control('bell', bool('visible')); break;
      case 'Banner': call('banner', box()); break;
      default: fail('unknown Tasc UI component');
    }
  }
  done();
}

const source = new URL('./screens.tsx', import.meta.url);
const header = new URL('../../firmware/main/ui_screens.h', import.meta.url);
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const result = compileScreens(readFileSync(source, 'utf8'));
  if (process.argv.length === 2) writeFileSync(header, result);
  else if (process.argv.length === 3 && process.argv[2] === '--check') {
    if (readFileSync(header, 'utf8') !== result) throw Error('Run node src/ui/screens.ts to refresh ui_screens.h');
  } else throw Error('Usage: node src/ui/screens.ts [--check]');
}
