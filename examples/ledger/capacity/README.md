# Ledger capacity test

This test-only SDK app has its own ID, `ledger-capacity`. Its [schema](sqlite.json) uses the same rows as [Ledger](../) and declares 64 logical pages. Each holds 32 entries of 16 bytes, for 2,048 rows and 32 KiB of payload. The SQLite file also includes its schema and B-tree pages. The guest still sees one 512-byte window.

The [QEMU test](../../../tools/emulator/capacity.mjs) installs the Rust package on disposable flash, fills the pages, then updates to Go. It changes the first entry on page 33 repeatedly to force a storage rotation, restarts the device and checks that browsing leaves flash unchanged. The host independently rebuilds the committed SQLite file from the flash map and verifies every field and the database integrity. The programmed and erased byte counters cover database storage only.

The two packages use the same keyboard controls. Press `f` to fill the first empty page or advance one page and fill it. Press `1`, `2` or `3` to inspect the first row of page 1, 33 or 64. Use `l` for the last row of the selected page and `a` to increase the first row’s amount and balance by one. The fixture uses synthetic data. Select **Enable saving** before advancing through multiple pages in the local firmware monitor.

## Reproduce the packages

Run from the Core root with the [SDK toolchains](../../../sdk/) installed.

```sh
fixture=examples/ledger/capacity
sdk/tasc build "$fixture" --language rust --output "$fixture/build/rust.tasc"
sdk/tasc build "$fixture" --language go --revision 2 --output "$fixture/build/go.tasc"
cmp "$fixture/build/rust.tasc" "$fixture/dist/rust.tasc"
cmp "$fixture/build/go.tasc" "$fixture/dist/go.tasc"
node --test "$fixture/capacity.test.ts"
```

The Node tests run both Wasm packages on the simulator host and compare all stored fields. For firmware verification, run `TASC_FROZEN=1 node /emulator/capacity.mjs` inside the firmware container with both compatible QEMU builds and the example packages mounted read-only.
