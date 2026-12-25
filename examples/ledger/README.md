# Ledger

Ledger is a paging example with **256 synthetic entries**. [Rust revision 1](dist/ledger.tasc) and [Go revision 2](dist/ledger-go.tasc) share an app ID, a [TSX view](ui.tsx) and an [SQL3 schema](sqlite.json). Each logical page holds 32 rows of 16 bytes. The guest sees one 512-byte window of the 4,096-byte payload at a time. SQLite's on-disk file also includes its schema and B-tree pages.

[Open Ledger in System Core](https://sim.tasc.run/core/?app=ledger) to try the same packages without installing firmware. The browser saves rows locally on each simulated device. Ledger has no portable cartridge database. Use QEMU to inspect [SQLite storage and memory use](../../docs/sqlite.md#paged-access-with-ledger).

## Try it locally

Open the [local QEMU monitor](http://127.0.0.1:4178/) with firmware supporting `tasc.page` and `tasc.query`. Choose **App Manager → Ledger · Rust v1**. Review the ID `ledger` and permissions, select **Install** and confirm. Close the dialog and select **Enable saving** before writing. Page numbers on screen start at 1. The underlying [SDK](../../sdk/) addresses them from 0.

| Button | Key | Action |
| --- | --- | --- |
| 1 through 8 | `1`–`8` | Select a page and show its first balance or **Empty** |
| Set | `f` | Replace all 32 rows of the current page with sample entries |
| +1 | `a` | Increment the first entry's amount and balance |
| 1st | `q` | Query the first entry with a positive sequence |
| 32 | `l` | Query the 32nd matching entry |

For example, press **8**, **Set**, **1st**. Expect `10000002250`. Press **+1** to get `10000002251`, then **32** to see `10000002560`. Use **Restart firmware** and launch Ledger again, or choose **App Manager → Ledger · Go v2 → Update** and confirm. The app opens on page 1. Select **8** to recover the edited balance. Grant saving again before making further changes after an update.

**Save first** means the page switch failed. Enable saving to keep read-only edits, or reboot QEMU and open Ledger again to discard them. Reopening the running app resumes its current page. **Filled 32** confirms that the guest populated its window. Check persistence after a restart.

## Rebuild and compare

From the Core root with the [SDK toolchains](../../sdk/) installed, run

```sh
sdk/tasc build examples/ledger --language rust
sdk/tasc build examples/ledger --language go --revision 2 --output examples/ledger/build/ledger-go.tasc
cmp examples/ledger/build/ledger.tasc examples/ledger/dist/ledger.tasc
cmp examples/ledger/build/ledger-go.tasc examples/ledger/dist/ledger-go.tasc
node --test examples/ledger/ledger.test.ts
```

The tests run both packaged guests against the simulator's page and query host, reopen the data in the other language and check every field. The local QEMU tests exercise the firmware's SQLite implementation separately.
