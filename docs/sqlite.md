# Private SQLite storage

**Experimental** · [SDK examples](../sdk/#versioned-tables-and-typed-queries) · [Calculator](../examples/calculator/) · [Storage contract](https://github.com/tasc-run/specs/blob/main/decisions/0007-private-sqlite.md)

The local ESP32-S3 firmware in QEMU stores app databases in emulated flash. [System Core](https://sim.tasc.run/core/) normally keeps app rows in browser storage. When you select portable Calculator history or Contacts, both environments use the same SQLite image format on the [virtual cartridge](virtual-cartridges.md). Export and import the cartridge to exchange sample data between them.

## Calculator on a virtual cartridge

[Move a history between devices](virtual-cartridges.md#take-calculator-history-to-another-device) with **Calculator history** selected at insertion. A read or write uses the same SQL2 descriptor on both Cores. The driver validates a bounded SQLite image, exposes the app’s 512-byte window and commits changes to that same cartridge. The host chooses the database by verified package identity. The guest has no path or SQL input. Download the image while mounted for independent inspection.

## Search and edit with Contacts

[Move an address book between devices](virtual-cartridges.md#take-contacts-to-another-device) by selecting **Contacts** before insertion. The shared SQL3 codec encodes four 512-byte SDK windows into a single bounded SQLite image. Each occupied slot maps to `people.position = window * 16 + row` with zero-based indices. Empty slots are omitted. Removing a record leaves other positions stable. The codec checks the pinned descriptor, field constraints and canonical bytes on import. The 16 KiB image limit applies separately to each approved database. SQLite file pages are 1,024 bytes each.

[Try Contacts](https://sim.tasc.run/core/?app=contacts) with invented records. The [Rust and Go guests](../examples/contacts/) share four SQL3 pages of 16 rows each. Search runs in the guest over packed names and numbers. Read-only navigation and cancelled edits leave the SQLite file untouched. The simulator stores records in browser storage. Use `TASC_DB_STRESS=1 pnpm firmware:contacts` from Workspace to test the real SQLite file on both emulated Cores, including a full directory and slot reuse.

## Paged access with Ledger

[Open Ledger](https://sim.tasc.run/core/?app=ledger) or install its [Rust and Go packages](../examples/ledger/) on a local SQL3 build. Choose **Enable saving** in QEMU. Press **8**, **Set**, **+1**, **1st**. Expect `10000002251`. Restart, open Ledger and select page 8 again. Ledger stays on the selected device and uses SQLite only in firmware.

A schema with `"pages": 8` gives each table eight ranges of its declared row count. The [SDK](../sdk/#versioned-tables-and-typed-queries) selects one range across all tables at a time. Ledger fits 32 rows in the guest’s 512-byte window and 256 across eight windows (4,096 bytes of logical data). Page and row indices in the SDK start at zero. Ledger labels its pages 1–8. The file stores `position = page * table.rows + local_position`. Queries see the current page, including unsaved edits. There is no implicit cross-page search.

The SDK accepts 2–64 logical pages. Keep the count fixed across updates, including schema migrations. Earlier SQL3 builds accept up to eight. Use a different app ID to try a different layout. The [capacity fixture](../examples/ledger/capacity/) uses `ledger-capacity` and leaves Ledger data alone.

The [SQLite VFS](../firmware/main/app_pager.c) reads the committed file in 1 KiB blocks. The selected rows across all tables share one transaction. Core compares rows, changes only the ones that differ and skips identical file blocks. A single edited row can still affect the file header and several B-tree blocks.

The SQLite cache target is three pages. Dirty pages can exceed this target. The shell keeps page zero for each slot, while the active guest holds one window and its cursor keeps a clean copy. These buffers, Wasm memory and the stack are separate from SQLite’s heap. At most 32 KiB of packed rows fit across 64 logical pages. The SQLite file must fit in 64 KiB including schema and B-tree overhead. Test the densest layout you intend to support. In the [host overflow test](../firmware/test/db_store_test.c), all 22 previously saved windows survived a failed save with a 62,464-byte file.

### Ledger measurements in local QEMU

On 25 December 2026 the [eight-page test](../tools/emulator/pages.mjs) filled 256 entries and edited pages 8, 1 and 4. We then changed one row 100 times, cycling across pages, on Rust and TinyGo Core with both Rust and Go guests. The previous [SQL3 implementation](https://github.com/tasc-run/core/commit/0da75b112e85b2e4161565377561a4247cdbe7cf) was instrumented with the same byte counters. Each pairing gave the same storage totals over those 100 edits.

| Database operations | Previous snapshots | Mapped blocks |
| --- | ---: | ---: |
| Bytes programmed | 819,200 | 216,064 |
| Bytes erased | 819,200 | 196,608 |
| SQLite file after edits | 8,192 B | 7,168 B |
| SQLite allocation peak since boot | 16,200 B | 15,656 B |

Programmed bytes fell by 73.6% and erased bytes by 76%. The new totals include two rotations. These counters exclude NVS metadata and package writes. They measure requests to the storage driver in QEMU. Device endurance needs hardware testing. Free heap at every tenth edit was 175,072 B with the Rust guest and 164,648 B with Go, 632 B below the previous implementation in each case.

The [64-page test](../tools/emulator/capacity.mjs) saved 2,048 entries in a 44,032-byte file on each Core. After updating the guest from Rust to Go, 32 edits on page 33 programmed 107,520 B and erased 98,304 B including one rotation. SQLite peaked at 19,248 B with zero bytes retained at each sample. The lowest recorded free heap was 64,284 B during the package update. An independent SQLite connection checked integrity and every row after reboot. Navigation and typed queries left the database unchanged.

See the [measurement tables](https://github.com/tasc-run/workspace/tree/main/docs/measurements) for cumulative counters by boot. Compare deltas within one boot only.

## Try a migration with Calculator

1. On a disposable device, install [Go revision 4](../examples/calculator/dist/legacy/calculator-go-v4.tasc), choose **Enable saving**, and enter `6 * 7 =`. The original SQL1 file contains one table, `history`.
2. Update to Rust revision 5. Use **Older** to find 42. A restart at this point retains the old database. The new package starts read-only.
3. Choose **Enable saving**. Core writes a new SQLite image with `PRAGMA user_version=2`. It preserves the original rows and adds an empty `stats` table. Enter `12 + 3 =`. The counter is now 1. It counts operations completed since migration or the last **Clear log**.
4. Update to Go revision 6. Reboot or switch Core, launch Calculator and browse both results. Enable saving again before making new entries. Removal deletes the database.

A revision 2 installation can also upgrade directly from compatible private bytes. SQL1 applications continue to work. A firmware build that predates SQL2 cannot run Calculator’s new query import. Browser previews use the same guest and [comparison rules](../simulator/core/query.ts) over local rows. For [portable Calculator history](virtual-cartridges.md#take-calculator-history-to-another-device), the simulator runs the firmware SQLite image encoder and decoder in WebAssembly. Both cores keep the selected database separate from local storage. The SDK preview is temporary, and the live [simulator](https://sim.tasc.run/core/?app=calculator) and [catalog](https://ui.tasc.run/) each keep their own browser data.

## Tables and queries

Declare [`sqlite.json`](../examples/calculator/sqlite.json) beside `ui.tsx` in a grid app with storage, `data.read`, `data.write` and `tasc_data`. The [SDK](../sdk/#versioned-tables-and-typed-queries) generates typed row and query functions for Rust and Go. One private database can contain up to four strict tables. Within a logical page, all tables together must fit in 512 bytes. Each table allows up to 64 rows and eight integer fields (`u8`, `i32`, `i64`). An all-zero row represents an empty position.

Calculator places the newest calculation at position zero. It stores ten 25-byte rows and one four-byte counter. Its named `operations` query selects rows where the operator is nonzero. The guest supplies the value and match offset. Core validates the table, field and comparison, reconstructs only that table from current rows in memory and binds both parameters in a prepared SQLite statement equivalent to this one.

```sql
SELECT position FROM "history"
WHERE "operator" != ?
ORDER BY position LIMIT 1 OFFSET ?
```

The guest reads the typed row at the returned position. This includes unsaved edits. A query never commits the window. Each firmware event has a budget of eight calls. Guests cannot supply SQL, another app ID, database handles or filenames.

Use `since` to append tables in consecutive schema versions. Keep all existing names, types, field order, row capacities and offsets unchanged. The package revision is independent of the schema version. Firmware rejects incompatible changes and downgrades before replacing the installed guest. General data transformations and destructive schema changes are outside this first migration format.

## Reproduce the measurements

From [Workspace](https://github.com/tasc-run/workspace), run `pnpm firmware:test` once if the images predate the appblocks partition. Then use the same read-only builds.

```sh
pnpm firmware:capacity
pnpm firmware:pages
TASC_DB_STRESS=1 pnpm firmware:pages
pnpm firmware:widgets
pnpm firmware:sqlite
TASC_DB_STRESS=1 pnpm firmware:sqlite
```

The [test](../tools/emulator/sqlite.mjs) uses disposable flash. Node independently opens the saved SQLite files, runs `PRAGMA integrity_check` and compares rows, counters and schema versions. It checks legacy migrations, rejected updates, read-only access, isolation, slot reuse, reboot, removal and unchanged firmware hashes. The monitor’s `status` command reports database, heap and stack counters.

### Historical Calculator SQL1 and SQL2 results, 24 December 2026

Both cores returned the same heap and SQLite readings. Free stack at boot differed by 32 bytes. Values below are bytes. The [SQL1 baseline](https://github.com/tasc-run/core/tree/336439482aaed656741fa38cb181428132cb20eb) used Calculator releases 3 and 4. SQL2 used releases 5 and 6. Each run began with two bundled Notes apps. Heap readings cover the whole firmware, including the different guest binaries.

| Measurement | SQL1 | SQL2 |
| --- | ---: | ---: |
| Free heap at boot | 263,784 | 263,768 |
| Free heap after saving 6 × 7 in Rust | 159,620 | 158,016 |
| Free heap after updating to Go and saving 12 + 3 | 146,544 | 145,176 |
| Minimum free heap during live replacement | 42,780 | 39,824 |
| Free heap after reboot | 263,316 | 263,292 |
| Free heap after relaunching Go | 146,544 | 145,160 |
| SQLite allocator peak through writes | 19,352 | 19,368 |
| SQLite allocator peak on cold restore | 9,760 | 10,288 |
| Calculator file | 2,048 | 3,072 |
| Rust firmware | 731,488 | 733,680 |
| TinyGo firmware | 729,184 | 731,392 |

After reboot and two typed queries, SQLite’s peak was **19,304 bytes**, including the cold restore. The query counter increased by two with zero persistent writes and no change in free heap. The lowest observed free main task stack through the update and query sequence was **13,552 bytes**. SQLite held zero live bytes at every idle sample. Encoding also allocates a separate 16,416-byte buffer. Restore allocates the stored file length plus 32 bytes, or 3,104 bytes for Calculator.

The extended run performed 100 saves for each of four combinations of guest and Core. At every tenth save from 10 to 100, free heap was 157,884 bytes for Rust Calculator and 145,032 for Go Calculator on either Core. After reboot, ten typed queries returned the latest ten results without any persistent writes. The stored count was 100.

## Flash and recovery

The [firmware container](../docker/firmware/Dockerfile) pins the [SQLite 3.55.0 amalgamation](https://sqlite.org/releaselog/3_55_0.html) by SHA-256. SQLite is [public domain](https://sqlite.org/copyright.html). The [engine](../firmware/main/app_db.c) opens one synchronous connection on the shell task, sets a 64 KiB SQLite heap limit and closes it after each operation. Filesystem opens, loadable extensions and WAL are disabled.

The [store](../firmware/main/app_store.c) allocates two 96 KiB zones per slot in `appblocks`. Each checkpoint appends changed blocks, verifies their contents and commits a new block map and file digest in NVS. A rotation copies the live blocks into the other zone. Core confirms the new map before erasing the previous zone. A retry skips occupied positions left by an interrupted write. Restart after an uncertain commit.

The previous `appdb` partition stays in place. Its two 16 KiB snapshots per slot remain readable. The first successful data or schema change promotes the file to the new format. Opening a legacy database or granting access without changes leaves it in place. See [virtual flash migration](../firmware/README.md) and the [failure tests](../firmware/test/db_store_test.c).

Private means scoped to the installed app on a trusted device. Flash and recovery copies are unencrypted. This experiment provides neither publisher authentication nor protection from a compromised host. Validate power loss, write latency, erase endurance, heap fragmentation and stack margins on the physical T-Deck Pro before increasing limits or using high-frequency writes.
