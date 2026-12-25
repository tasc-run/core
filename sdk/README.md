# Tasc App SDK

Build an installable WebAssembly app with Rust or Go and a small declarative UI. The host supplies the font, layout, focus, input and rendering. This experimental SDK targets firmware with the `TUI1` extension to `tasc.events.v1`. Earlier countdown-only firmware needs a runtime upgrade once. The commands below compile the guest only.

Use [Secure Storage](secure-storage.md) to require encryption at rest or keep small private records. See the [protected device and cartridge guide](../docs/secure-storage.md) for recovery and portability.

## Start a project

Use Node.js 22.23.4 or newer with TypeScript stripping. From the Core root add this checkout’s CLI to the current shell. You can also use `node /path/to/core/sdk/cli.ts`.

```sh
export PATH="$PWD/sdk:$PATH"
tasc create my-counter --language rust
cd my-counter
tasc build
tasc dev
```

Open [the local preview](http://127.0.0.1:4190/) and try the counter with the arrow keys, Enter, a direct key or a tap. Edit a button label in `ui.tsx` and save. A successful changed build restarts the app with empty state. A failed build leaves the last working preview and reports details in the terminal. Stop with Ctrl+C. Use `--port 4191` to change the loopback port.

- Rust requires `rustc` with the `wasm32-unknown-unknown` target. Custom toolchains may set `RUST_SYSROOT` and `RUST_LLD`.
- For Go use `tasc create my-counter-go --language go`. Put Go, TinyGo with `wasm-unknown` support and `wasm-opt` on PATH. The CLI compiles the main file and generated bindings together in a temporary module with external module fetching disabled.
- The [Calculator example](../examples/calculator/) includes both languages. In a dual project `main.rs` is the default. Pass `--language go` to build or preview the Go guest. These commands do not overwrite source files.

The local preview runs your own compiled code in the browser with semantic HTML and the Tasc Terminal font. It has no durable device state or firmware execution budget. Use trusted sources only. Check actual device pixels and package behavior in the local QEMU monitor.

## Install or update

Start the [local monitor](https://github.com/tasc-run/workspace/blob/main/docs/index.md#run-tasc-locally) with the compatible runtime. Use temporary flash when testing. The install command targets the active Core, changes the installed package and launches it. Keep a copy of unsaved edits before doing this.

```sh
tasc install build/my-counter.tasc
# Change the source, then package the next release under the same ID.
tasc build --revision 2 --output build/my-counter-v2.tasc
tasc install build/my-counter-v2.tasc
```

The same command selects install for an empty slot and update for a higher revision of an existing event app. The CLI checks the package locally, reads the device inventory and compares the monitor’s inspection with the exact ID, revision and digest. The write uses that digest and the same monitor revision. It accepts success only after the monitor returns the expected release running with read-only access. Reopen or refresh the monitor to see the new session. If a response is lost, check App Manager before retrying. Already installed revisions and downgrades are rejected.

The default monitor is `http://127.0.0.1:4178`. For an isolated monitor use `--port 4188`. Install never starts QEMU, switches Core or rebuilds a firmware image. Package integrity checks do not establish publisher identity. Review the source and permissions before installing.

## Source and ABI

- `app.json` uses the [v1 package format](../firmware/apps/package.ts). Each UI guest requests `data.read`, requires `display` and `storage`, and can declare `touch` and `keyboard` as optional features. The starter needs no write grant. Keep IDs stable across releases. `--revision` overrides the manifest number for one build.
- `main.rs` or `main.go` handles events and supplies display text. A single guest source file plus generated bindings is supported. Rust declares `mod ui;` and provides a panic handler. Go uses `package main`, exported Wasm functions and a main function.
- `ui.tsx` compiles into static bytes linked into the guest Wasm. The generated `tasc_ui()` export returns a pointer to the 144-byte [layout](../firmware/main/widget_page.h). The manifest, compiled module and digest form `build/<id>.tasc` by default. Relative `--output` paths resolve from the shell’s current directory.
- `tasc_event(event, key, state)` returns a private 32-bit state. Event 0 restores the guest. Event 7 supplies the button’s ASCII action code. Event 6 is reserved for suspension. `tasc_view(state, field)` returns a pointer to a NUL-terminated printable ASCII string. Field 3 is the value (up to 16 characters), field 4 is the caption (up to 20). The guest has one 64 KiB memory page.

Calculator, Ledger and Contacts use TUI1. The host’s [system TSX templates](../src/ui/) also cover the Notes editor, Timer countdown and Organizer sheets. Those views use dedicated app interfaces. The guest compiler accepts the fixed TSX structure below, optionally wrapped in `export default (...);`. A grid has one to four columns and one to five complete rows. Each action is a unique printable non-space ASCII character. A title fits 15 characters, a button label fits three. Use double-quoted attributes in the order shown. Use named XML entities for reserved characters. Expressions, imports, additional elements and arbitrary JavaScript are unsupported.

```tsx
<Stack title="Counter">
  <Text bind="caption" />
  <Text bind="value" />
  <Grid columns={3}>
    <Button action="-">-</Button>
    <Button action="C">C</Button>
    <Button action="+" primary>+</Button>
  </Grid>
</Stack>
```

See the [Rust](starter/main.rs) and [Go](starter/main.go) handlers. From Core run `node --test sdk/*.test.ts examples/calculator/calculator.test.ts` to check parsing, project creation, installation safeguards and the two packaged examples without guest compilers.

## GNSS and radio

Use the [Field lab device import](../docs/field-lab.md) with the optional features declared in the manifest. [Trail](../examples/trail/) reads a fresh sample and [Mesh](../examples/mesh/) stages one channel message. Both have Rust and Go implementations. [Find Me](../examples/find-me/) combines these services with explicit review and a second check before sending. The standalone SDK preview reports both services off.

## Organizer services

A [Calendar, Clock or Tasks guest](../examples/organizer/) uses the `tasc.events.v1` package format. Add `services.json` containing exactly one field, for example `{ "kind": "calendar" }`. The supported values are `calendar`, `clock` and `tasks`. Keep `ui.tsx`, `tasc_event` and `tasc_view` for fallback. Declare `data.read` and `data.write`. Actual service permissions depend on the user’s approval of the release. The service requires a valid device clock.

Core owns durable system records and runs scheduled reminders while another app is open. The guest sees its approved category and requests at most one change per foreground action. This release keeps service guests separate from private SQLite, checkpoint and clipboard windows. Omit `sqlite.json`, `tasc_data` and `tasc_clipboard`. Database handles and raw positions from other categories are never passed to the guest. The SDK dev preview displays the fallback layout. Use the Core simulator or a compatible QEMU monitor for the service callback.

The [binding generator](services.ts) supplies three exports and validates the window size at compile time. Implement a callback in the guest source. For example, to indicate whether the first slot is occupied in an otherwise empty view, start with the regular starter and use these snippets. A missing or hidden record has kind zero.

```rust
// main.rs, alongside mod ui and the regular event and view handlers
fn service(action: u32, input: &ui::ServiceInput, out: &mut ui::ServiceOutput) -> u32 {
    if action == 7 { return 3; }
    out.lines[0][..6].copy_from_slice(b"Agenda");
    if input.records[0].kind != 0 {
        out.lines[1][..5].copy_from_slice(b"Entry");
    }
    0
}
```

```go
// main.go, alongside the regular event and view handlers
func service(action uint32, input *ServiceInput, out *ServiceOutput) uint32 {
    if action == 7 { return 3 }
    copy(out.Lines[0][:], "Agenda")
    if input.Records[0].Kind != 0 {
        copy(out.Lines[1][:], "Entry")
    }
    return 0
}
```

### Callback contract

`tasc_service_kind()` returns 1 for Calendar, 2 for Clock or 3 for Tasks. `tasc_services()` points to a fixed 4,096-byte little-endian window. `tasc_step_service(action)` calls the guest's `service` function with fresh input and zeroed output. The host owns the input, including grants. Do not retain references across callbacks.

| Action | Meaning |
| --- | --- |
| 0, 1 | Refresh or deliver a mutation result, open a fresh session |
| 2, 3, 4 | Left, middle and right soft keys |
| 5, 6, 7 | Up, down and back |
| 8, 9 | Append input text or backspace |
| 10, 11 | Right or left arrow |

| Return | Meaning |
| --- | --- |
| 0 | Draw the twelve output lines and use the requested input mode |
| 1 | Propose a record at the target slot. Zero requests creation |
| 2 | Request deletion of a 1-based slot |
| 3 | Return to the Organizer menu |

Only a foreground action can request a mutation. Draw the next frame when the host immediately sends action 0 with the result. Result codes are 0 for normal refresh, 1 for success, 2 for permission denied, 3 for full storage, 4 for invalid input and 5 for storage failure. On a successful write, the host supplies the saved slot. Confirm a change only after success.

| Window offset | Contents |
| --- | --- |
| 0–11 | Three u32 values for UTC Unix minutes, local civil minutes and monotonic uptime seconds |
| 12–19 | Byte flags for Italian, 12-hour time, day first, Sunday first, grant mask (read 1, write 2, notify 4), result, saved slot, reserved |
| 20–99 | Input text, up to 79 UTF-8 bytes with zero padding |
| 100–127 | Five u32 local civil minute readings for Rome, London, Tokyo, New York and Sydney, then eight reserved bytes |
| 128–3199 | 32 input records, 96 bytes each. Slots outside the approved category are zeroed |
| 3200–3295 | Proposed output record |
| 3296–3327 | Target slot, input mode (0 none, 1 text, 2 digits), then 30 reserved bytes |
| 3328–4095 | Twelve zero-padded UTF-8 lines of 64 bytes each. Heading up to 19 characters, seven body lines and a hint up to 23 characters each, three soft key labels up to seven characters each |

Each record begins with local civil minutes (u32), then one byte each for kind (0 empty, 1 appointment, 2 alarm, 3 task, 4 timer), reminder lead (0, 10, 60 or 255 for off), flags (1 acknowledged, 2 done) and repeat (0 once, 1 daily, 2 weekly, 3 monthly). The title occupies 80 bytes with a mandatory zero terminator and zero padding. Leave the last eight bytes zero. An undated task has zero time, no alert and no recurrence. For a dated record, use the displayed local date and time expressed as minutes since 1970-01-01 on a civil calendar. Core handles UTC conversion.

## Private data and clipboard

TUI1 guests can export either or both functions below. Each returns a stable byte offset into the fixed 64 KiB memory page. Reserve separate, non-overlapping regions within that page. Both exports are optional. The starter needs neither.

| Export | Size | Contract |
| --- | --- | --- |
| `tasc_data() -> i32` | 512 bytes | The host restores the saved bytes or zeros before event 0. Events 8, 9, 10 and 11 request older, newer, recall and erase history. |
| `tasc_clipboard() -> i32` | 32 bytes | Event 12 writes the selected text into the buffer for copy. Event 13 consumes text placed there by the host for paste. Use 1–31 printable ASCII bytes followed by zero padding. |

Events 8–13 pass zero as the second argument to `tasc_event`. The app defines its private format. Keep it compatible across updates. [Calculator](../examples/calculator/#history-and-clipboard) stores the ten latest operations and resets the current calculation on launch. Clipboard transfers require an explicit action. The device clipboard lives in RAM and is excluded from saved records.

Request `data.read` and `data.write` to support persistence. In the QEMU monitor choose **Enable saving** after each install or update. The saved record survives a compatible update and reboot. Changes made while saving is disabled remain in memory unless saving is subsequently enabled. Removal discards the record. The [browser simulator](https://sim.tasc.run/core/?app=calculator) automatically saves the reviewed Calculator releases to local browser storage when available. It does not share data with QEMU or the SDK development server.

## Private SQLite table

Core chooses the device or cartridge store before opening the guest. [Portable Calculator history](../docs/virtual-cartridges.md#take-calculator-history-to-another-device) uses the normal SQL2 bindings for Rust v5 and Go v6. [Portable Contacts](../docs/virtual-cartridges.md#take-contacts-to-another-device) uses four SQL3 windows for Rust v1 and Go v2. Each approved app has its own SQLite image. The guest cannot name a file, change the selected source or read other private stores.

For a persistent collection, add [`sqlite.json`](../examples/calculator/sqlite.json) beside `ui.tsx` and export `tasc_data()` as described above. Keep `data.read` in the manifest and request `data.write` to save. The SDK generates typed row helpers and a `tasc_sqlite()` export pointing to the [164-byte schema descriptor](../firmware/main/app_db.h). Applications without the schema file keep their existing storage behavior.

```json
{
  "table": "measurements",
  "rows": 16,
  "columns": [
    { "name": "present", "type": "u8" },
    { "name": "value", "type": "i32" },
    { "name": "time", "type": "i64" }
  ]
}
```

Core selects the database for the installed app and manages transactions, bound integer values and persistence. App code has no database filename, handle or arbitrary SQL interface. The original SQL1 format supports one table of 1–64 rows and 1–8 columns. The implicit primary key `position` starts at zero. Names must match `[a-z][a-z0-9_]{0,14}` and cannot begin with `sqlite_`. Column names must be distinct and cannot be `position`.

The app sees a packed, little-endian 512-byte window. Types `u8`, `i32` and `i64` use 1, 4 and 8 bytes respectively. Multiply their combined width by the number of rows to check the window limit. Leave unused bytes zero. An all-zero row represents an empty position, so include a presence flag when zero is a valid record.

For the schema above, use these helpers inside the guest event handler, with `data` referencing the same 512-byte array returned by `tasc_data()`.

```rust
// data: &mut [u8; 512]
let row = ui::SqliteRow { col_present: 1, col_value: -12, col_time: 123 };
row.prepend(data);
let newest = ui::SqliteRow::read(data, 0);
```

```go
// data is a *[512]byte.
row := SQLiteRow{Col_present: 1, Col_value: -12, Col_time: 123}
row.Prepend(data)
newest, found := ReadSQLiteRow(data, 0)
```

Prepending shifts older records one position and drops the oldest when full. For random access use `row.write(data, position)` in Rust or `row.Write(data, position)` in Go. Both return false for an out-of-range position. Reads return `None` in Rust or a false second result in Go for empty or out-of-range rows. To clear a position, write `ui::SqliteRow::default()` or `SQLiteRow{}`.

Use firmware with SQL1 support. Earlier runtimes can ignore the extra export. **Enable saving** creates the private database and imports any compatible existing bytes. An SQL1-to-SQL1 update requires the same schema and resets the write grant. Keep the table, row count, column names, order and types stable. Use a separate app ID when testing a different layout. Uninstalling removes access to the saved database.

The preview watches `sqlite.json` and rebuilds on save. It uses an ephemeral in-memory window. To verify SQLite persistence and recovery, use [Calculator in local QEMU](../examples/calculator/#history-and-clipboard).

## Versioned tables and typed queries

Use SQL2 on firmware that supports versioned schemas and the `tasc.query` import. An app package revision and its database version are independent. For instance, [Calculator revisions 5 and 6](../examples/calculator/) both use schema version 2.

To extend the SQL1 example above, preserve the original table as the first entry and add a table in version 2. A new app can start with one or more tables at version 1. Use an empty `queries` array if no filters are needed.

```json
{
  "version": 2,
  "tables": [
    {
      "since": 1, "table": "measurements", "rows": 16,
      "columns": [
        { "name": "present", "type": "u8" },
        { "name": "value", "type": "i32" },
        { "name": "time", "type": "i64" }
      ]
    },
    {
      "since": 2, "table": "stats", "rows": 1,
      "columns": [{ "name": "count", "type": "i32" }]
    }
  ],
  "queries": [
    { "name": "below", "table": "measurements", "column": "value", "op": "lt" }
  ]
}
```

- Append tables in migration order. Start `since` at 1, advance by at most one between tables and end at `version`. Keep previously released tables unchanged, including their order, capacity, columns and introduction versions. Renaming, dropping or resizing a table requires a separate data migration outside this interface.
- Up to four tables share one private database and one 512-byte window. The same row, column and naming limits apply to each table. The packed descriptor must fit in 164 bytes. The SDK rejects layouts that exceed either limit.
- Each update resets the write grant. Verify the old rows before choosing **Enable saving** to persist the migration. Added tables start empty. A query definition lives in guest code, so changing a filter alone needs no schema version increase.
- The SDK adds the table name to the row helpers, capitalizing its first letter. Use `ui::SqliteStatsRow` in Rust or `SQLiteStatsRow` in Go. Prepending affects only that table.

A named query takes a typed value and a zero-based match offset. It returns a position in the current window, including unsaved edits. Rows sort by ascending `position` and empty slots are skipped. The available comparisons are `eq`, `ne`, `lt`, `le`, `gt` and `ge`. The value type matches the column, with `i32` for `position`. Only bound values cross the host boundary. The guest cannot supply raw SQL.

For the first measurement below −5, run this inside an event handler after initialization.

```rust
match ui::query_below(-5, 0) {
    Ok(Some(position)) => {
        if let Some(row) = ui::SqliteMeasurementsRow::read(data, position) {
            let _value = row.col_value;
        }
    }
    Ok(None) => { /* No matching row. */ }
    Err(()) => { /* Host query failed. */ }
}
```

```go
position, ok := QueryBelow(-5, 0)
if !ok {
    // Host query failed.
} else if position >= 0 {
    if row, found := ReadSQLiteMeasurementsRow(data, position); found {
        _ = row.Col_value // Use the selected value here.
    }
} // A successful query with position -1 has no match.
```

The host function takes zero-based table and column indices, an operator code (0–5 in the order above), a signed 64-bit value and an offset. Column 255 selects `position`. Core returns position plus one, zero for no match or −1 on error. Firmware allows up to eight query calls per event, including view generation. Use the generated wrappers for the language-specific results shown above. The SDK preview emulates lookup in memory. Only the local firmware runs these queries through SQLite.

## Paged tables

Add a top-level `"pages": 8` to a versioned `sqlite.json` to opt into SQL3. Choose 2–64 pages or omit the field to keep SQL2. Earlier SQL3 builds accept at most eight pages. Keep the page count fixed when updating an installed app. Each page repeats the same table layout and shares a single 512-byte window across its tables. For example, [Ledger](../examples/ledger/) stores 32 records of 16 bytes per page, giving 256 records across eight pages. An empty `queries` array works with paging too.

[Contacts](../examples/contacts/) uses four pages and 16 rows per page to store 64 synthetic names and phone numbers. Its Rust and Go guests search one 512-byte window at a time and save only on confirmation. The [example](../examples/contacts/#storage-and-search) describes the packed fields and how the host resumes a search.

At 64 pages the [capacity example](../examples/ledger/capacity/) stores 32 KiB of rows, exposing 512 bytes at a time. The entire SQLite file has a separate 64 KiB limit, including table and index overhead. Sparse layouts can fit even when filling every position would exceed that limit. Test the densest data you expect to store. If a save exceeds 64 KiB, Core retains the previous checkpoint.

Each fresh guest starts on page zero. Opening an already running app resumes its current page. Switching pages replaces the contents of `tasc_data`. Row positions, query offsets and prepends apply only to the selected page. To identify a row across pages, keep both its page and position. Never retain a Rust reference to the buffer across a page switch.

Select the next page from an event handler before reading or editing rows.

```rust
let page = ui::db_current_page();
if page < ui::DB_PAGES - 1 && ui::db_page(page + 1) {
    // Borrow the data window here and read the selected page.
}
```

```go
page := DBCurrentPage()
if page < DBPages - 1 && DBPage(page + 1) {
    // Read the selected page here.
}
```

Changing pages does not save edits. If the current page has changed, finish the event and let Core checkpoint it before switching. In read-only mode, restore the original bytes or choose **Enable saving** first. Check the boolean return value before accessing the destination. A failed switch leaves the current page selected. Core permits four page changes per event. Checking the current index and reselecting the same page do not count as changes.

The generated helpers use `tasc.page(i32) -> i32`. Passing −1 asks for the current page. A valid index selects a page and returns its index. An error returns −1. The unsigned current-page helpers expose this as `0xffffffff`, outside the valid range.
