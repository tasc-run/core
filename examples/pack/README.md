# Pack

A reusable offline packing list. Each trip can start with the same items and a fresh set of check marks.

Use **New**, type or paste an item, then press **OK**. **Edt** opens the selected name. **Bk** removes the final character, **Esc** discards the draft, and Copy in the list copies the current name. A paste that would exceed 16 printable ASCII characters is rejected in full. Saving trims outside spaces and rejects an empty name.

**<** and **>** wrap around the list. In `03 [x] 02/05 packed`, the third item is checked and two of five are packed. **Chk** toggles the current item. **Del** removes it and **Rst** clears all checks while keeping every name. Both operations wait for **OK**, and **Esc** cancels. At 16 items, delete one before adding another.

## Data

Rust revision 1 and Go revision 2 use the same private SDK SQLite table, `items`, in one 512-byte window. The two little-endian 64-bit fields hold the name and a byte stores its check mark. Rows are contiguous and a deletion closes the gap. Reopening starts at the first item. The draft stays in memory. Persistence needs writable storage, and encryption depends on the active Core volume.

## Build and test

From Core with the [SDK toolchain](../../sdk/) available, run

```sh
node sdk/cli.ts build examples/pack --language rust --output examples/pack/dist/pack.tasc
node sdk/cli.ts build examples/pack --language go --revision 2 --output examples/pack/dist/pack-go.tasc
node --test examples/pack/pack.test.ts
```

The tests check the release pins, manifest, compiled TSX and SQLite descriptor. They fill all 16 rows and reopen the same storage in both language directions.
