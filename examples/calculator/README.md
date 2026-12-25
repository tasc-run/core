# Calculator

Calculator is an installable Tasc UI app. [Rust revision 5](dist/calculator.tasc) and [Go revision 6](dist/calculator-go.tasc) use the same [manifest](app.json), [TSX view](ui.tsx) and app ID. Install the second file as an update to the first. Either package runs on either system Core. All arithmetic, input processing and formatting execute in the guest. The host draws the two fields and keypad, moves focus and delivers declared actions.

## Try it

In the local QEMU monitor, open **App Manager** and choose the first package. Check the ID, revision and permissions before installing. Use firmware with TUI1, SQL2 and the `tasc.query` import. These releases require all three. Once a compatible runtime is running, install, update and remove Calculator without rebuilding the firmware.

Use the arrow keys to select a button, then press Enter, or tap a key. Try these sequences after clearing the display with **C**.

| Keys | Result |
| --- | --- |
| `6 * 7 =` | `42` |
| `0.1 + 0.2 =` | `0.3` |
| `1 + 2 * 3 =` | `9` |
| `200 + 15 % =` | `230` |
| `120 * 25 % =` | `30` |
| `9 / 0 =` | Division by zero. Enter a digit to start again. |

**Del** removes the last digit or cancels a pending operation. **+/-** changes the sign, including when starting the second operand. A second operator replaces the previous one until a digit is entered. Calculations run left to right. With addition and subtraction, percent uses the first operand as its base. Otherwise percent divides by 100.

Both implementations use signed fixed point with eight whole digits and six fractional digits. Additional fractional keystrokes are ignored. Multiplication and division round to the nearest millionth, with ties away from zero. Out-of-range inputs or results show an error.

## History and clipboard

Choose **Enable saving** to keep the last ten completed operations across restarts and package updates. Updates reset this grant. Without a write grant, changes stay in memory. An unfinished calculation resets on restart. Calculator has no access to Notes.

Enable [Calculator history on a virtual cartridge](../../docs/virtual-cartridges.md#take-calculator-history-to-another-device) to carry the same database between devices. The app can remain installed.

Both releases use the same [SQLite schema](sqlite.json) and [generated row bindings](../../sdk/#private-sqlite-table). Core owns a private SQLite database for this app. Position 0 is the newest row in the `history` table. For `6 * 7 =`, the columns `operator`, `lhs`, `rhs` and `result` hold 42 (the ASCII code for *), 6000000, 7000000 and 42000000. **Older**, **Newer** and **Use result** call the generated `operations` query to select a matching row in position order, skipping entries with a zero operator.

Schema version 2 adds a one-row `stats` table. Its `completed` counter starts at zero on migration and counts successful operations even after their results leave the ten-row history. It stops at 2,147,483,647. Clearing the log empties both tables.

To check migration on a fresh temporary QEMU device, follow these steps.

1. Install the [Go revision 2 fixture](dist/legacy/calculator-go.tasc), enable saving and enter `6 * 7 =`.
2. Update to the [Go revision 4 fixture](dist/legacy/calculator-go-v4.tasc). Check **Older** for 42 and enable saving again to import the private bytes into the original SQL1 table.
3. Update to Rust revision 5. Confirm 42 is still present. Enable saving to persist the second table and enter `C 1 - 2 =`.
4. Update to Go revision 6, enable saving again, restart and choose **Launch**. Press **Older** twice. Expect `-1` followed by `42`.

The local browser preview uses an ephemeral buffer. The public simulator uses its own browser storage.

If a query fails, **History unavailable** appears in the caption. Retry the same action to continue from the same position. The pending calculation and saved records stay intact.

**Older** shows the newest operation first. **Newer** returns toward the live calculation. **Use result** inserts the selected result into the current operand. For example, enter `6 * 7 =`, then `9 -`, open the previous record and recall `42`. Press `=` to get `-33`. To discard the entire history, use the separate history clear command. The **C** key resets only the current calculation.

Every successful binary calculation counts, including intermediate results in a chain. A standalone percent calculation is recorded as well. A percentage applied to a pending operation appears as the evaluated operand. The 20-column caption marks shortened operands with `>`. The result retains full precision.

**Copy** takes the visible number, including a result in history. **Paste** replaces one operand. Paste a single signed or unsigned decimal with a dot or comma and at most eight whole and six fractional digits. Invalid text leaves the pending calculation intact.

Both modules export `tasc_data()` for a 512-byte private buffer and `tasc_clipboard()` for a separate, zero-padded 32-byte text buffer. The host restores private data before event 0. Each history record uses one ASCII operator followed by three little-endian signed 64-bit integers in millionths, holding the left operand, right operand and result. Records start at byte zero, newest first. An unused record starts with zero. Bytes 250–253 hold the little-endian signed 32-bit counter. The remaining 258 bytes are reserved. Events 8–13 select older, newer, recall, clear history, copy and paste respectively.

## Build and verify

Run these commands from the Core root with Node.js, the [SDK](../../sdk/), Rust targeting `wasm32-unknown-unknown` and TinyGo targeting `wasm-unknown`. The compiler embeds the TSX layout and SQL2 descriptor in each module. Local builds go into the ignored `build/` directory.

```sh
sdk/tasc build examples/calculator --language rust
sdk/tasc build examples/calculator --language go --revision 6 --output examples/calculator/build/calculator-go.tasc
cmp examples/calculator/build/calculator.tasc examples/calculator/dist/calculator.tasc
cmp examples/calculator/build/calculator-go.tasc examples/calculator/dist/calculator-go.tasc
node --test examples/calculator/calculator.test.ts sdk/sqlite.test.ts
```

The packaged releases were built with Rust 1.99.1 and TinyGo 0.45.0 using Go 1.27.5. Other compiler versions may produce different bytes. The tests execute both current releases and both legacy migration fixtures, compare embedded layouts and schemas with their sources, check arithmetic against an independent integer oracle, exchange private records between languages and exercise the clipboard. Each current module imports only `tasc.query` and uses one 64 KiB memory page.

For a local preview with rebuilds on save, run `sdk/tasc dev examples/calculator --language rust`. With a compatible local monitor running on port 4178, the same SDK can install or update the guest.

```sh
sdk/tasc install examples/calculator/dist/calculator.tasc
sdk/tasc install examples/calculator/dist/calculator-go.tasc
```

The [QEMU test](../../tools/emulator/widgets.mjs) uses a separate disposable flash file per Core. It checks installation, arithmetic, input, raster output, updating, rebooting, relaunching and removing the app. It compares the firmware binary, ELF, pristine flash image and running firmware partition before and after the test.
