# Contacts

[Open Contacts in the simulator](https://sim.tasc.run/core/?app=contacts) or install [Rust v1](dist/contacts.tasc) and update to [Go v2](dist/contacts-go.tasc) on the local QEMU monitor. Both releases use the same [TSX view](ui.tsx), application ID and [schema](sqlite.json). Either release runs on either system Core.

Use invented names and numbers only. By default each device keeps its own records in browser storage or emulated flash. Uninstalling Contacts in QEMU removes the local records. Storage is unencrypted.

[Move the address book between devices](../../docs/virtual-cartridges.md#take-contacts-to-another-device) by selecting **Contacts** before insertion. A separate SQLite file on the cartridge holds all four windows. Ejection restores the local book. Export the entire cartridge to move it between browser and QEMU. In QEMU install the app on both devices and enable saving on each writable insertion.

## Try it

1. Choose **New** or press **N**. Type `Ada`, press **Enter**, type `+00128` and press **Enter** again. The second confirmation saves the record. Use **OK** in place of Enter on the grid.
2. Add another contact. Choose **Fnd** (**F**), type `ad` or `128`, then confirm. The star before the slot number marks a filtered result. Browse with **<** and **>**. **Esc** returns to the full list.
3. Choose **Edt** (**E**). **Bk** removes the last character. Confirm the name, change the number and confirm again. **Esc** discards the draft. Copy a selected number with **Ctrl+C** or **Cmd+C** in the simulator. Paste into an active field.
4. Choose **Del** (**D**), then **Esc** to keep the record or **OK** to delete it. New entries reuse the first free slot.

The directory holds 64 contacts. Each field takes up to 16 printable ASCII characters. Names are trimmed and cannot be empty or a single underscore. Numbers accept digits and an optional leading plus sign. Leading zeroes are preserved.

## Storage and search

Four SQL3 pages hold 16 records each. Each record packs the zero-padded name and number into four little-endian 64-bit integers. A zero first name byte identifies an empty slot. The guest sees one 512-byte window of the 2,048-byte payload. SQLite also needs space for its schema and page structure.

The guest searches both fields by substring, ignoring ASCII case. A filtered scan checks at most four candidates per step to stay within the interpreter budget. The hosts advance **Searching / OK** automatically. On a manual event console, send **OK** to continue. Browsing, searching and cancelling a draft leave the stored records unchanged.

## Build and verify

From the Core checkout with the [SDK toolchains](../../sdk/) installed, run

```sh
sdk/tasc build examples/contacts --language rust --output examples/contacts/build/rust.tasc
sdk/tasc build examples/contacts --language go --revision 2 --output examples/contacts/build/go.tasc
node --test examples/contacts/contacts.test.ts
sdk/tasc dev examples/contacts --language rust
```

Use `--language go` for the other preview. SDK previews keep data in memory. For persistence tests use the [local monitor](../../firmware/#contacts) or run these commands from [Workspace](https://github.com/tasc-run/workspace) after building both SQL3 firmware images once.

```sh
pnpm firmware:contacts
pnpm firmware:portable-contacts
TASC_DB_STRESS=1 pnpm firmware:contacts
```

The default run crosses the first page boundary with 17 records. The full run fills all 64 slots. Both use disposable flash, inspect the SQLite rows independently and check the same data after an app update, restart and Core change. These images are for QEMU only.
