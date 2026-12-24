# Private SQLite storage

**Experimental · local ESP32-S3 QEMU firmware** · [SDK bindings](../sdk/#private-sqlite-table) · [Calculator source](../examples/calculator/) · [SQL1 format](https://github.com/tasc-run/specs/blob/main/decisions/0007-private-sqlite.md)

## Try Calculator

Install Rust revision 3 from App Manager and choose **Enable saving**. Enter `6 * 7 =`. Update to Go revision 4, restart and launch Calculator. **Older** shows 42 and its operands. The display starts fresh, and the update resets the write grant. Enable saving again before making new entries. Either Core can restore the same device. Removal deletes the database.

A revision 2 installation can upgrade directly. The first write grant on the new release imports its saved history. The [browser simulator](https://sim.tasc.run/core/?app=calculator) and [catalog](https://ui.tasc.run/) run the same guests with separate, origin-local storage. Only the firmware test below checks SQLite.

## Add a database to an app

1. Start with a grid app and declare `data.read`, `data.write` and the storage requirement. Export a private `tasc_data` window.
2. Add [`sqlite.json`](../examples/calculator/sqlite.json) beside `ui.tsx`. Build with `tasc build`. Use the [generated Rust or Go helpers](../sdk/#private-sqlite-table) to read, replace and prepend rows.
3. Keep the same app ID, ABI and schema when updating a saved database. The App Manager rejects a change of table, column layout or capacity. Install only trusted packages.

Core supplies one database per opted-in app and one strict table with an implicit integer primary key, `position`. Pack up to 64 rows with up to eight integer fields (`u8`, `i32`, `i64`) within 512 bytes total. An all-zero row represents an empty position. Calculator uses 10 × 25 bytes. Its newest entry is at position zero, with the ASCII operator and three signed values in millionths. SQLite resides in firmware. Guests cannot select a filename or issue SQL.

## Reproduce the measurements

From [Workspace](https://github.com/tasc-run/workspace), run `pnpm firmware:test` once if the images predate SQL1. Then run the following against the same read-only builds.

```sh
pnpm firmware:widgets
pnpm firmware:sqlite
```

The [test](../tools/emulator/sqlite.mjs) uses disposable flash. It reads the SQLite image independently through Node, runs `PRAGMA integrity_check` and compares the stored integers with the original calculations. It covers the ten-row limit, upgrade from legacy data, rejection of malformed and incompatible schemas, isolation between IDs, reboot, uninstall and slot reuse. It checks hashes for the binary, ELF and base flash and compares the running firmware partition. The monitor’s `status` command also reports memory counters.

### QEMU results, 24 December 2026

Both cores returned the same free heap in bytes at each point. The [baseline](https://github.com/tasc-run/core/tree/75ee1ba91c7f1b5c78c8c1df719b5773073cee96) used Calculator releases 1 and 2. The new pair used releases 3 and 4. Each run started with a clean device and two bundled Notes apps.

| Stage | Before | With SQLite |
| --- | ---: | ---: |
| Boot | 262,308 | 263,784 |
| Rust guest after saving 6 × 7 | 159,728 | 159,620 |
| Update to Go, before enabling writes | 145,736 | 146,544 |
| Go guest after saving 12 + 3 | 145,604 | 146,544 |
| Reboot, before launching Calculator | 261,708 | 263,316 |
| Relaunch Go | 145,596 | 146,544 |
| Remove Calculator | 261,708 | 263,316 |

These are whole-firmware measurements. The main task stack reservation fell from 32 to 24 KiB to preserve maximum-size package updates. App sizes, static data and heap layout also changed. Use the separate high-water readings to assess transient costs.

- SQLite allocator peak was **19,352 bytes** through the writes and **9,760 bytes** on cold restore. The allocator reported zero live bytes at each sample. A separate 8,224-byte buffer holds the image and padding during database work. The saved Calculator file occupied **2,048 bytes**.
- The system’s minimum free heap was **130,296 bytes** through the first save and **42,780 bytes** during replacement, when two guests coexist. The lowest observed free main task stack through the second save was **14,448 bytes**. Low-water readings reset at reboot.
- Rust firmware grew from 342,080 to **731,488 bytes**. TinyGo grew from 339,888 to **729,184 bytes**. Both fit the 1 MiB factory partition. The additional flash cost is roughly 380 KiB per build, plus the 256 KiB data partition.

## Flash and limits

The [firmware container](../docker/firmware/Dockerfile) pins the [SQLite 3.55.0 amalgamation](https://sqlite.org/releaselog/3_55_0.html) by SHA-256. SQLite is [public domain](https://sqlite.org/copyright.html). The [engine](../firmware/main/app_db.c) opens one in-memory connection on the shell task, uses bound integer parameters and enforces a 64 KiB SQLite heap limit. It closes the connection after each operation. Filesystem opens, loadable extensions and WAL are disabled.

The [store](../firmware/main/app_store.c) rotates two 16 KiB banks per app slot in `appdb` and limits an individual image to 8 KiB. When rows change, Core writes a complete image to the inactive bank and checks the contents before committing the new reference in NVS. On reboot the reference selects the image. NVS holds the schema, digest and location alongside app metadata. It has no second copy of the SQLite rows. A failed or uncertain write stops further saving until restart. See [recovery tests](../firmware/test/db_store_test.c) and [virtual flash migration](../firmware/README.md).

Private means scoped to the installed app on a trusted device. Flash and recovery copies are unencrypted. This experiment provides neither publisher authentication nor protection from a compromised host. Validate power loss, write latency, erase endurance, heap fragmentation and stack margins on the physical T-Deck Pro before increasing limits or using high-frequency writes.
