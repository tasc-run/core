# Private SQLite storage

**Experimental · local ESP32-S3 QEMU firmware** · [SDK examples](../sdk/#versioned-tables-and-typed-queries) · [Calculator](../examples/calculator/) · [Storage contract](https://github.com/tasc-run/specs/blob/main/decisions/0007-private-sqlite.md)

## Paged access with Ledger

[Open Ledger](https://sim.tasc.run/core/?app=ledger) or install its [Rust and Go packages](../examples/ledger/) on a local SQL3 build. Choose **Enable saving** in QEMU. Press **8**, **Set**, **+1**, **1st**. Expect `10000002251`. Restart, open Ledger and select page 8 again. The browser has separate local data. Only the firmware uses SQLite.

A schema with `"pages": 8` gives each table eight ranges of its declared row count. The [SDK](../sdk/#versioned-tables-and-typed-queries) selects one range across all tables at a time. Ledger fits 32 rows in the guest’s 512-byte window and 256 across eight windows (4,096 bytes of logical data). Page and row indices in the SDK start at zero. Ledger labels its pages 1–8. The file stores `position = page * table.rows + local_position`. Queries see the current page, including unsaved edits. There is no implicit cross-page search.

The [bank VFS](../firmware/main/app_pager.c) feeds SQLite from the app’s committed flash bank. Range reads use the integer primary key and touch only the selected rows. Cold verification hashes the file in 256-byte chunks. A save replaces the selected range in one transaction. SQLite writes changed blocks to the inactive bank. Core copies unchanged blocks one KiB at a time, verifies the result and commits the new reference in NVS. A small edit can therefore still require rewriting a whole bank image. This design bounds RAM use while retaining recovery. It does not address flash wear.

SQL3 uses a three-page SQLite cache target with spills disabled during commit. Dirty pages may exceed that target. The shell retains its existing page-zero copy per slot, the active guest holds one window and its cursor keeps a clean copy to guard unsaved edits. The transfer buffers, guest memory and stack are separate from SQLite’s allocator. SQL1 and SQL2 retain the original in-memory image path. Compatible schemas can upgrade to SQL3 with old data on page zero. Changing a published page count or downgrading is rejected.

### Ledger measurements in local QEMU

The [reproducible test](../tools/emulator/pages.mjs) fills eight pages, changes individual rows on pages 8, 1 and 4, restarts and runs 16 typed queries in nonsequential page order. A second SQLite engine opens the saved flash file, checks integrity and compares every field. Rust-to-Go updates also switch between the two cores in both directions. The normal run produced identical readings on both cores.

| Bytes | Rust app | Go app |
| --- | ---: | ---: |
| Free heap after first and eighth fill | 175,852 | 165,428 |
| Free heap after reboot and relaunch | 175,712 | 165,304 |
| SQLite peak through the eight fills | 15,656 | 15,656 |
| SQLite peak through three subsequent edits | 16,024 | 16,024 |
| SQLite peak on cold restore | 10,472 | 10,472 |
| SQLite peak after navigation and queries | 19,248 | 19,248 |

The file grew from 2,048 to 7,168 bytes during filling and to 8,192 after editing. Navigation and queries caused zero database writes. The [host failure tests](../firmware/test/db_store_test.c) also fill a schema with unusually high row overhead. The fourth logical page exceeded the 16 KiB file limit. All three earlier pages in the 13,312-byte checkpoint remained readable. Physical latency, power loss and endurance have not been tested.

## Try a migration with Calculator

1. On a disposable device, install [Go revision 4](../examples/calculator/dist/legacy/calculator-go-v4.tasc), choose **Enable saving**, and enter `6 * 7 =`. The original SQL1 file contains one table, `history`.
2. Update to Rust revision 5. Use **Older** to find 42. A restart at this point retains the old database. The new package starts read-only.
3. Choose **Enable saving**. Core writes a new SQLite image with `PRAGMA user_version=2`. It preserves the original rows and adds an empty `stats` table. Enter `12 + 3 =`. The counter is now 1. It counts operations completed since migration or the last **Clear log**.
4. Update to Go revision 6. Reboot or switch Core, launch Calculator and browse both results. Enable saving again before making new entries. Removal deletes the database.

A revision 2 installation can also upgrade directly from compatible private bytes. SQL1 applications continue to work. A firmware build that predates SQL2 cannot run Calculator’s new query import. Browser previews use the same guest and [comparison rules](../simulator/core/query.ts) over local rows. Only the firmware runs SQLite. The SDK preview is temporary, and the live [simulator](https://sim.tasc.run/core/?app=calculator) and [catalog](https://ui.tasc.run/) each keep their own browser data.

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

From [Workspace](https://github.com/tasc-run/workspace), run `pnpm firmware:test` once if the images predate SQL3. Then use the same read-only builds.

```sh
pnpm firmware:pages
TASC_DB_STRESS=1 pnpm firmware:pages
pnpm firmware:widgets
pnpm firmware:sqlite
TASC_DB_STRESS=1 pnpm firmware:sqlite
```

The [test](../tools/emulator/sqlite.mjs) uses disposable flash. Node independently opens the saved SQLite files, runs `PRAGMA integrity_check` and compares rows, counters and schema versions. It checks legacy migrations, rejected updates, read-only access, isolation, slot reuse, reboot, removal and unchanged firmware hashes. The monitor’s `status` command reports database, heap and stack counters.

### Calculator SQL1 and SQL2 results, 24 December 2026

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

The [store](../firmware/main/app_store.c) rotates two 16 KiB banks per app slot within the 256 KiB `appdb` partition. A single image may use the full 16 KiB bank. In a separate QEMU capacity test on each Core, four tables of 63, 63, 1 and 1 rows with four u8 fields each filled the 512-byte window. The resulting 9,216-byte SQLite file passed an independent integrity check. A typed query selected the last matching row after reboot. The [host regression](../firmware/test/app_db_test.c) covers this layout. When rows or the schema change, Core updates all affected tables in one transaction, stages the new image and verifies it before committing its reference in NVS. A failed or uncertain write stops further saving until restart. The [recovery tests](../firmware/test/db_store_test.c) cover interrupted migrations, failed commits and corruption. See [virtual flash migration](../firmware/README.md).

Private means scoped to the installed app on a trusted device. Flash and recovery copies are unencrypted. This experiment provides neither publisher authentication nor protection from a compromised host. Validate power loss, write latency, erase endurance, heap fragmentation and stack margins on the physical T-Deck Pro before increasing limits or using high-frequency writes.
