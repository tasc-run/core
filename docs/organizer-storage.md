# Organizer storage on firmware

[Calendar, Clock and Tasks](../firmware/main/organizer.h) use a shared Core service. The service authorizes requests and supplies each guest with the rows for its category. The firmware owns a separate SQLite database and the guest receives no database handle. The browser has its own persistence layer. It does not open the firmware flash.

## Records

The service has 32 slots shared by appointments, alarms, tasks and timers. A free slot consists of 96 zero bytes. An occupied slot maps to one row of the SQLite `organizer` table with a 1-based integer primary key and schema version 1. The wire record uses little-endian integers.

| Offset | SQLite column | Value |
| --- | --- | --- |
| 0–3 | `utc` | Unix minutes, 2000–2099. Zero is reserved for an undated task with no alert or recurrence. |
| 4 | `kind` | 1 appointment, 2 alarm, 3 task, 4 timer |
| 5 | `lead` | 0, 10 or 60 minutes early, or 255 for silent |
| 6 | `flags` | Bit 0 acknowledged, bit 1 done |
| 7 | `recurrence` | 0 once, 1 daily, 2 weekly, 3 monthly |
| 8–87 | `title` | Up to 79 UTF-8 bytes followed by zero padding |
| 88–91 | `anchor` | Original UTC minute for a recurring item, or zero |
| 92–95 | `ack_time` | Last acknowledgment in UTC minutes, or zero |

The two trailing fields belong to the system. The service omits them from guest snapshots. Acknowledgment history follows the lifetime of the record and retains its latest acknowledgment. Deleting the record removes its history from the live database.

## Upgrade and recovery

The 4 MiB QEMU flash layout adds `organizer` at `0x3e0000`, immediately after `appblocks`. Existing addresses and sizes stay unchanged. The local launcher accepts the previous layout only if all 128 KiB to be claimed are erased. Before switching it saves the previous image with suffix `.pre-organizer` and owner-only permissions. An occupied region, unsupported layout or backup collision leaves the old image intact. Older layouts retain their own [migration paths](../tools/emulator/flash.mjs).

On first load, Core checks the old `calendar/agenda_v1` NVS blob with the selected Core's agenda validator. Every valid appointment retains its slot, UTC instant, title, lead and acknowledgment. Old appointments start without recurrence or an acknowledgment timestamp. The original blob stays intact. A device without a legacy agenda starts with zero rows and performs no database writes until the first change.

Each save produces a new SQLite image in memory. Firmware rotates through eight 16 KiB banks. It writes the next bank, reads it back and verifies SHA-256 before switching the active reference in the NVS key `calendar/organizer_v1`. An initialization marker reserves previously erased space before the first write so a failed import can be retried. A failed or ambiguous reference commit stops further writes until reload. Once a database is committed, emptying it does not reimport the legacy agenda. An unreadable reference, a failed digest check or an unsupported version stops loading and writing. Back up the entire flash before recovery.

Data, legacy records and local backups are **unencrypted**. Old banks may retain previous values after a delete. The digest checks accidental damage. A party able to replace both the flash and its reference can replace the data.

## Reproduce the checks

Run `node --test tools/emulator/flash.test.mjs` from Core for layout compatibility and backup refusal. The firmware container's `sh test/run.sh` includes [service tests](../firmware/test/organizer_test.c) and [storage fault injection](../firmware/test/organizer_store_test.c) against both Rust and TinyGo host builds. The tests use disposable in-memory partition and NVS stubs, a test digest and the same SQLite amalgamation as firmware.

On the Linux host in the firmware image, 32 occupied slots with 79-byte titles used a 6,144-byte SQLite image and a measured SQLite allocation peak of 23,000 bytes for the test data. Encoding also allocates a temporary 16,416-byte image buffer. The service record array is 3,072 bytes. These figures exclude the rest of the firmware, interpreter and stack. They are host measurements and do not predict total device heap or physical flash endurance.
