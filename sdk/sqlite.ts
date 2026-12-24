// SPDX-License-Identifier: MPL-2.0
// Each schema describes a packed data window. SQL and database filenames stay in Core.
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

function readTable(input: unknown, versioned: boolean, start: number) {
  const keys = ['table', 'rows', 'columns'];
  if (versioned) keys.push('since');
  const { table, rows, columns, since = 1 } = fields(input, keys);
  if (typeof since !== 'number' || !Number.isInteger(since) || since < 1 || since > 4)
    throw Error('Specify an integer migration version from 1 to 4');
  if (typeof rows !== 'number' || !Number.isInteger(rows) || rows < 1 || rows > 64)
    throw Error('Specify 1–64 SQLite rows');
  if (!Array.isArray(columns) || !columns.length || columns.length > 8)
    throw Error('Specify 1–8 SQLite columns');
  const names = new Set(['position']);
  let stride = 0;
  const layout: { name: string; type: keyof typeof widths; offset: number; width: number }[] = [];
  for (const column of columns) {
    const { name, type } = fields(column, ['name', 'type']);
    const key = identifier(name);
    if (names.has(key)) throw Error('Reserved or duplicate SQLite column ' + key);
    names.add(key);
    if (type !== 'u8' && type !== 'i32' && type !== 'i64') throw Error('Expected u8, i32 or i64');
    layout.push({ name: key, type, offset: stride, width: widths[type] });
    stride += widths[type];
  }
  if (start + rows * stride > 512) throw Error('SQLite rows exceed the 512-byte private window');
  return { table: identifier(table), since, start, stride, rows, columns: layout };
}

const operations = ['eq', 'ne', 'lt', 'le', 'gt', 'ge'];
type Table = ReturnType<typeof readTable>;

function readQueries(input: unknown, tables: Table[]) {
  if (!Array.isArray(input)) throw Error('Expected an array of named SQLite queries');
  const names = new Set<string>();
  return input.map(entry => {
    const { name, table, column, op } = fields(entry, ['name', 'table', 'column', 'op']);
    const key = identifier(name);
    if (names.has(key)) throw Error('Duplicate SQLite query ' + key);
    names.add(key);
    const index = tables.findIndex(t => t.table === table);
    if (index < 0) throw Error('Unknown SQLite query table');
    const { columns, rows } = tables[index];
    const field = column === 'position' ? 255 : columns.findIndex(c => c.name === column);
    if (field < 0) throw Error('Unknown SQLite query column');
    const code = typeof op === 'string' ? operations.indexOf(op) : -1;
    if (code < 0) throw Error('Unsupported SQLite query operator');
    const type: keyof typeof widths = field === 255 ? 'i32' : columns[field].type;
    return { name: key, index, field, code, type, rows };
  });
}

export function compileSchema(source: string) {
  const input = JSON.parse(source);
  const bytes = Buffer.alloc(164);
  if (!input || !Object.hasOwn(input, 'version')) {
    const first = readTable(input, false, 0);
    bytes.write('SQL1');
    bytes[4] = first.columns.length;
    bytes[5] = first.rows;
    bytes.write(first.table, 8, 'ascii');
    first.columns.forEach((column, i) => {
      bytes.write(column.name, 24 + i * 17, 'ascii');
      bytes[40 + i * 17] = tags[column.type];
    });
    return { ...first, bytes, tables: [first], queries: [], versioned: false };
  }

  const keys = ['version', 'tables', 'queries'];
  if (Object.hasOwn(input, 'pages')) keys.push('pages');
  const { version, tables: entries, queries, pages } = fields(input, keys);
  if (pages !== undefined && (typeof pages !== 'number' || !Number.isInteger(pages) || pages < 2 || pages > 64))
    throw Error('Specify 2–64 SQLite pages or omit pages for a single window');
  if (!Array.isArray(entries) || !entries.length || entries.length > 4)
    throw Error('Specify 1–4 SQLite tables');
  const tables: Table[] = [];
  const body: number[] = [];
  let previous = 0, start = 0;
  for (const entry of entries) {
    const t = readTable(entry, true, start);
    if (tables.some(other => other.table === t.table)) throw Error('Duplicate SQLite table ' + t.table);
    if (t.since < previous || t.since > previous + 1) throw Error('Noncontiguous SQLite migration');
    previous = t.since;
    start += t.rows * t.stride;
    tables.push(t);
    body.push(t.since, t.rows, t.columns.length, ...Buffer.from(t.table), 0);
    for (const col of t.columns) body.push(tags[col.type], ...Buffer.from(col.name), 0);
  }
  if (previous !== version) throw Error('SQLite version must match the final migration');
  if (body.length > 156) throw Error('SQLite schema exceeds the 164-byte descriptor');
  bytes.write(pages === undefined ? 'SQL2' : 'SQL3');
  bytes[4] = previous;
  bytes[5] = tables.length;
  if (pages !== undefined) bytes[6] = pages;
  bytes.set(body, 8);
  return { ...tables[0], bytes, tables, queries: readQueries(queries, tables), versioned: true };
}

type Schema = ReturnType<typeof compileSchema>;

export function sqliteBindings(schema: Schema, language: Language) {
  const { bytes, tables, queries, versioned } = schema;
  const rows = tables.map(t => rowBinding(t, language, versioned ? capital(t.table) : '')).join('');
  const bindings = (bytes[6] ? pageBindings(bytes[6], language) : '') +
    (queries.length ? queryBindings(queries, language) : '');
  if (language === 'rust') return `
static SQL_SCHEMA: [u8; 164] = [${bytes.join(',')}];
#[no_mangle]
pub extern "C" fn tasc_sqlite() -> u32 { SQL_SCHEMA.as_ptr() as u32 }

${rows}${bindings}`;
  return `
var tascSchema = [164]byte{${bytes.join(',')}}

//go:wasmexport tasc_sqlite
func tascSQLite() uint32 { return uint32(uintptr(unsafe.Pointer(&tascSchema[0]))) }

${rows}${bindings}`;
}

function capital(name: string) { return name[0].toUpperCase() + name.slice(1); }
const goType = { u8: 'uint8', i32: 'int32', i64: 'int64' };

function rowBinding({ columns, rows, stride, start }: Table, language: Language, name: string) {
  if (language === 'rust') return `
#[allow(dead_code)]
#[derive(Default)]
pub struct Sqlite${name}Row {
${columns.map(c => `    pub col_${c.name}: ${c.type},`).join('\n')}
}

#[allow(dead_code)]
impl Sqlite${name}Row {
    pub fn read(data: &[u8; 512], position: usize) -> Option<Self> {
        if position >= ${rows} { return None; }
        let start = ${start} + position * ${stride};
        let row = &data[start..start + ${stride}];
        if row.iter().all(|&b| b == 0) { return None; }
        Some(Self {
${columns.map(c => `            col_${c.name}: ${c.type}::from_le_bytes(row[${c.offset}..${c.offset + c.width}].try_into().ok()?),`).join('\n')}
        })
    }

    pub fn prepend(&self, data: &mut [u8; 512]) {
        data.copy_within(${start}..${start + stride * (rows - 1)}, ${start + stride});
        self.write(data, 0);
    }

    pub fn write(&self, data: &mut [u8; 512], position: usize) -> bool {
        if position >= ${rows} { return false; }
        let start = ${start} + position * ${stride};
        let row = &mut data[start..start + ${stride}];
${columns.map(c => `        row[${c.offset}..${c.offset + c.width}].copy_from_slice(&self.col_${c.name}.to_le_bytes());`).join('\n')}
        true
    }
}
`;
  return `
type SQLite${name}Row struct {
${columns.map(c => `    Col_${c.name} ${goType[c.type]}`).join('\n')}
}

func ReadSQLite${name}Row(data *[512]byte, position int) (SQLite${name}Row, bool) {
    var row SQLite${name}Row
    if position < 0 || position >= ${rows} { return row, false }
    start := ${start} + position * ${stride}
${columns.map(c => `    for i := 0; i < ${c.width}; i++ {
        row.Col_${c.name} |= ${goType[c.type]}(data[start + ${c.offset} + i]) << (8 * i)
    }`).join('\n')}
    return row, row != (SQLite${name}Row{})
}

func (row SQLite${name}Row) Prepend(data *[512]byte) {
    copy(data[${start + stride}:${start + stride * rows}], data[${start}:])
    row.Write(data, 0)
}

func (row SQLite${name}Row) Write(data *[512]byte, position int) bool {
    if position < 0 || position >= ${rows} { return false }
    start := ${start} + position * ${stride}
${columns.map(c => `    for i := 0; i < ${c.width}; i++ {
        data[start + ${c.offset} + i] = byte(row.Col_${c.name} >> (8 * i))
    }`).join('\n')}
    return true
}
`;
}

function pageBindings(pages: number, language: Language) {
  if (language === 'rust') return `
#[link(wasm_import_module = "tasc")]
extern "C" {
    #[link_name = "page"]
    fn tasc_page(page: i32) -> i32;
}

#[allow(dead_code)]
pub const DB_PAGES: u32 = ${pages};

#[allow(dead_code)]
pub fn db_page(page: u32) -> bool {
    page < DB_PAGES && unsafe { tasc_page(page as i32) == page as i32 }
}

#[allow(dead_code)]
pub fn db_current_page() -> u32 {
    unsafe { tasc_page(-1) as u32 }
}
`;
  return `
//go:wasmimport tasc page
func tascPage(page int32) int32

const DBPages uint32 = ${pages}

func DBPage(page uint32) bool {
    return page < DBPages && tascPage(int32(page)) == int32(page)
}

func DBCurrentPage() uint32 { return uint32(tascPage(-1)) }
`;
}

function queryBindings(queries: Schema['queries'], language: Language) {
  if (language === 'rust') return `
#[link(wasm_import_module = "tasc")]
extern "C" {
    #[link_name = "query"]
    fn tasc_query(table: i32, column: i32, op: i32, value: i64, offset: i32) -> i32;
}
${queries.map(q => `
#[allow(dead_code)]
pub fn query_${q.name}(value: ${q.type}, offset: u32) -> Result<Option<usize>, ()> {
    if offset >= ${q.rows} { return Ok(None); }
    match unsafe { tasc_query(${q.index}, ${q.field}, ${q.code}, i64::from(value), offset as i32) } {
        0 => Ok(None),
        position @ 1..=${q.rows} => Ok(Some((position - 1) as usize)),
        _ => Err(()),
    }
}
`).join('')}`;
  return `
//go:wasmimport tasc query
func tascQuery(table, column, op int32, value int64, offset int32) int32
${queries.map(q => `
func Query${capital(q.name)}(value ${goType[q.type]}, offset uint32) (int, bool) {
    if offset >= ${q.rows} { return -1, true }
    result := tascQuery(${q.index}, ${q.field}, ${q.code}, int64(value), int32(offset))
    if result < 0 || result > ${q.rows} { return -1, false }
    return int(result) - 1, true
}
`).join('')}`;
}
