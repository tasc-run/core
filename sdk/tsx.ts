// SPDX-License-Identifier: MPL-2.0
// Static TSX subset. Parse the entire file without executing any project code.
export type Language = 'rust' | 'go';

function literal(raw: string, limit: number, name: string) {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  const value = raw.replace(/&(amp|lt|gt|quot|apos);/g, (_, key) => entities[key]);
  if (!value.trim() || value.length > limit || /[^ -~]/.test(value))
    throw Error(name + ' must be 1–' + limit + ' printable ASCII characters');
  return value;
}

export function compileUI(source: string) {
  if (source.length > 16384) throw Error('ui.tsx exceeds 16 KiB');
  let rest = source.trimStart();
  function take(pattern: RegExp, expected: string) {
    const match = pattern.exec(rest);
    if (!match) {
      const line = source.slice(0, source.length - rest.length).split('\n').length;
      throw Error('ui.tsx:' + line + ' expected ' + expected);
    }
    rest = rest.slice(match[0].length).trimStart();
    return match;
  }
  if (rest.startsWith('export')) take(/^export\s+default\s+/, 'export default');
  const wrapped = rest.startsWith('(');
  if (wrapped) take(/^\(/, '(');
  const title = take(/^<Stack\s+title="([^"]*)"\s*>/, '<Stack title="…">')[1];
  take(/^<Text\s+bind="caption"\s*\/>/, '<Text bind="caption" />');
  take(/^<Text\s+bind="value"\s*\/>/, '<Text bind="value" />');
  const columns = Number(take(/^<Grid\s+columns=\{([1-4])\}\s*>/, '<Grid columns={1…4}>')[1]);
  const data = Buffer.alloc(144);
  data.write('TUI1');
  data[4] = columns;
  data.write(literal(title, 15, 'Title'), 8, 'ascii');
  const actions = new Set<string>();
  while (rest.startsWith('<Button')) {
    const [, key, primary, label] = take(
      /^<Button\s+action="([^"]*)"(\s+primary)?\s*>([^<{}]*)<\/Button\s*>/,
      '<Button action="…">…</Button>');
    const action = literal(key, 1, 'Action');
    if (actions.has(action)) throw Error('Duplicate action ' + action);
    if (actions.size >= columns * 5) throw Error('Grid exceeds five rows');
    const offset = 24 + actions.size * 6;
    data[offset] = action.charCodeAt(0);
    data[offset + 1] = Number(Boolean(primary));
    data.write(literal(label.trim(), 3, 'Button label'), offset + 2, 'ascii');
    actions.add(action);
  }
  take(/^<\/Grid\s*>/, '</Grid>');
  take(/^<\/Stack\s*>/, '</Stack>');
  if (wrapped) take(/^\)/, ')');
  if (rest.trim() !== ';' && rest) throw Error('Unexpected text after </Stack>');
  if (!actions.size || actions.size % columns) throw Error('Use one to five complete rows');
  data[5] = actions.size;
  return data;
}

export function bindings(data: Uint8Array, language: Language) {
  const bytes = data.join(',');
  if (language === 'rust') return `static UI: [u8; 144] = [${bytes}];
#[no_mangle]
pub extern "C" fn tasc_ui() -> u32 { UI.as_ptr() as u32 }
`;
  return `package main
import "unsafe"

var tascLayout = [144]byte{${bytes}}

//go:wasmexport tasc_ui
func tascUI() uint32 { return uint32(uintptr(unsafe.Pointer(&tascLayout[0]))) }
`;
}
