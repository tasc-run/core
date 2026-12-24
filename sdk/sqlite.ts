// SPDX-License-Identifier: MPL-2.0
// SQL1 describes a packed data window. SQL and database filenames stay in Core.
import type { Language } from './tsx.ts';

const widths = { u8: 1, i32: 4, i64: 8 };
const tags = { u8: 1, i32: 2, i64: 3 };

function fields(input: unknown, keys: string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).length !== keys.length || keys.some(k => !Object.hasOwn(input, k)))
    throw Error('sqlite.json must specify exactly ' + keys.join(', '));
  return input as Record<string, unknown>;
}

function identifier(name: unknown) {
  if (typeof name !== 'string' || !/^[a-z][a-z0-9_]{0,14}$/.test(name) || name.startsWith('sqlite_'))
    throw Error('Invalid SQLite identifier. Use 1–15 lowercase letters, digits or underscores, starting with a letter. Avoid sqlite_.');
  return name;
}

export function compileSchema(source: string) {
  const { table, rows, columns } = fields(JSON.parse(source), ['table', 'rows', 'columns']);
  if (typeof rows !== 'number' || !Number.isInteger(rows) || rows < 1 || rows > 64)
    throw Error('Specify 1–64 SQLite rows');
  if (!Array.isArray(columns) || !columns.length || columns.length > 8)
    throw Error('Specify 1–8 SQLite columns');
  const bytes = Buffer.alloc(164);
  bytes.write('SQL1');
  bytes[4] = columns.length;
  bytes[5] = rows;
  bytes.write(identifier(table), 8, 'ascii');
  const names = new Set(['position']);
  let stride = 0;
  const layout: { name: string; type: keyof typeof widths; offset: number; width: number }[] = [];
  for (const [index, column] of columns.entries()) {
    const { name, type } = fields(column, ['name', 'type']);
    const key = identifier(name);
    if (names.has(key)) throw Error('Reserved or duplicate SQLite column ' + key);
    names.add(key);
    if (type !== 'u8' && type !== 'i32' && type !== 'i64') throw Error('Expected u8, i32 or i64');
    const start = 24 + index * 17;
    bytes.write(key, start, 'ascii');
    bytes[start + 16] = tags[type];
    layout.push({ name: key, type, offset: stride, width: widths[type] });
    stride += widths[type];
  }
  if (rows * stride > 512) throw Error('SQLite rows exceed the 512-byte private window');
  return { bytes, stride, rows, columns: layout };
}

type Schema = ReturnType<typeof compileSchema>;

export function sqliteBindings(schema: Schema, language: Language) {
  const { bytes, columns, rows, stride } = schema;
  if (language === 'rust') return `
static SQL_SCHEMA: [u8; 164] = [${bytes.join(',')}];
#[no_mangle]
pub extern "C" fn tasc_sqlite() -> u32 { SQL_SCHEMA.as_ptr() as u32 }

#[allow(dead_code)]
#[derive(Default)]
pub struct SqliteRow {
${columns.map(c => `    pub col_${c.name}: ${c.type},`).join('\n')}
}

#[allow(dead_code)]
impl SqliteRow {
    pub fn read(data: &[u8; 512], position: usize) -> Option<Self> {
        if position >= ${rows} { return None; }
        let start = position * ${stride};
        let row = &data[start..start + ${stride}];
        if row.iter().all(|&b| b == 0) { return None; }
        Some(Self {
${columns.map(c => `            col_${c.name}: ${c.type}::from_le_bytes(row[${c.offset}..${c.offset + c.width}].try_into().ok()?),`).join('\n')}
        })
    }

    pub fn prepend(&self, data: &mut [u8; 512]) {
        data.copy_within(0..${stride * (rows - 1)}, ${stride});
        self.write(data, 0);
    }

    pub fn write(&self, data: &mut [u8; 512], position: usize) -> bool {
        if position >= ${rows} { return false; }
        let start = position * ${stride};
        let row = &mut data[start..start + ${stride}];
${columns.map(c => `        row[${c.offset}..${c.offset + c.width}].copy_from_slice(&self.col_${c.name}.to_le_bytes());`).join('\n')}
        true
    }
}
`;
  const goType = { u8: 'uint8', i32: 'int32', i64: 'int64' };
  return `
var tascSchema = [164]byte{${bytes.join(',')}}

//go:wasmexport tasc_sqlite
func tascSQLite() uint32 { return uint32(uintptr(unsafe.Pointer(&tascSchema[0]))) }

type SQLiteRow struct {
${columns.map(c => `    Col_${c.name} ${goType[c.type]}`).join('\n')}
}

func ReadSQLiteRow(data *[512]byte, position int) (SQLiteRow, bool) {
    var row SQLiteRow
    if position < 0 || position >= ${rows} { return row, false }
    start := position * ${stride}
${columns.map(c => `    for i := 0; i < ${c.width}; i++ {
        row.Col_${c.name} |= ${goType[c.type]}(data[start + ${c.offset} + i]) << (8 * i)
    }`).join('\n')}
    return row, row != (SQLiteRow{})
}

func (row SQLiteRow) Prepend(data *[512]byte) {
    copy(data[${stride}:${stride * rows}], data[:])
    row.Write(data, 0)
}

func (row SQLiteRow) Write(data *[512]byte, position int) bool {
    if position < 0 || position >= ${rows} { return false }
    start := position * ${stride}
${columns.map(c => `    for i := 0; i < ${c.width}; i++ {
        data[start + ${c.offset} + i] = byte(row.Col_${c.name} >> (8 * i))
    }`).join('\n')}
    return true
}
`;
}
