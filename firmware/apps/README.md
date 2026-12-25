# App packages

The two bundled apps use the shared Notes interface. [Timer](../../experiments/timer-wasm/) uses `tasc.events.v1` and ships as installable [Rust v1](timer.tasc) and [Go v2](timer-go.tasc) packages with one ID. Inspect them with `node firmware/apps/pack.mjs inspect firmware/apps/timer.tasc` from Core. They require a timer, display and storage and request `data.read` and `data.write`. They have one private 32-bit state value per installed app. Installation or update starts read-only. Removing the app erases that value.

The [SDK](../../sdk/) also builds event packages for [Calculator](../../examples/calculator/), [Ledger](../../examples/ledger/) and [Contacts](../../examples/contacts/) with compiled button grids and [private storage](../../docs/sqlite.md). [Calendar, Clock and Tasks](../../examples/organizer/) use shared scheduling services. Try the reviewed packages in [System Core](https://sim.tasc.run/core/) or install trusted builds through [App Manager](../#app-manager) in QEMU.

## Notes

The [Rust](../../experiments/notes-wasm/notes.rs) and [Go](../../experiments/notes-wasm/notes.go) implementations of Notes are MPL-2.0 firmware inputs. Each WebAssembly module has a JSON manifest with an app ID, positive revision, ABI and requested permissions. Both request `notes.read` and `notes.write`. To package a read-only variant, declare only `notes.read`. The firmware controls the effective grant.

## Device requirements

The [bundled manifest](rust.json) uses `tasc.app.v1`. Its `requires` array lists the features the app needs to start. The Notes ABI requires at least `display` and `storage`. Its `optional` array lists features the app can use when enabled, such as `keyboard` and `touch`. Both arrays must be present. Each [feature name](../drivers/device.ts) can occur at most once across the two arrays. A feature declaration never grants access to data.

Core checks requirements against the active device. For example, adding `gnss` to `requires` makes Notes incompatible with an adapter that provides no location service. Put it in `optional` if the app can continue without a position. A v1 module can import the `tasc.feature` function to query declared features. An enabled device feature alone does not provide an API for reading a sensor.

Legacy `tasc.app.v0` packages retain their original bytes, import rules and five manifest fields. Core treats those packages as requiring `display` and `storage` with no optional features.

## Pack and inspect

From Core, use Node.js 22.23.4 or newer. Choose a new output path for each `pack` invocation.

```sh
cd firmware/apps
out=$(mktemp -d)
node pack.mjs pack rust.json rust.wasm "$out/notes.tasc"
node pack.mjs inspect "$out/notes.tasc"
node pack.mjs bundle "$out/firmware"
node pack.mjs examples "$out/examples"
```

`inspect` verifies the header, lengths and SHA-256 trailer. It validates the Wasm module and checks import and export names and kinds without executing it. The firmware checks function signatures on activation. A digest covers the header and module. Anyone can recompute it, so it cannot prove the identity of a publisher.

The 56-byte v1 header extends the 48-byte v0 layout with two little-endian 32-bit masks at offsets 48 and 52 for required and optional features. Byte 4 selects the format. The first feature in the [driver list](../drivers/device.ts) occupies bit zero. The module limit remains 65,536 bytes. The entire v1 package can use up to 65,624 bytes including its 32-byte trailer.

## Test a local release

The examples command verifies the bundled inputs before packaging their modules as `field-notes-v1.tasc` (Rust) and `field-notes-v2.tasc` (Go). Use the [App Manager](../#app-manager) to install v1 and update it to v2. Both files implement the same shared Notes interface. The number in the manifest determines the revision regardless of the filename.

For your own build, give the app a distinct ID in a copy of the JSON manifest, pack the compatible module and inspect the output. For updates, keep the same ID and increase the revision. Local installations require the owner's approval in the monitor and leave the build inputs and allowlist untouched. Only install code you trust. Each installed Notes app can read the entire note.

## Approving bundled changes

The [source and module digests](sha256.json) cover the two source files, compiler recipe and binaries. Separately, [trusted.json](trusted.json) pins the two approved package digests. The firmware build runs `bundle`, which checks both manifests and packages against the approved IDs and digests before writing `rust.tasc`, `go.tasc` and `trusted.h` to its build directory. Repeated runs leave matching outputs unchanged.

For intentional changes, review the [build and verification instructions](../../experiments/notes-wasm/README.md), increase the affected revision and check the requested permissions. Rebuild independently, pack and inspect the new module. Update the reviewed digest in `trusted.json` explicitly. Run `node --test test/package.test.ts` from Core and `pnpm firmware:test` from Workspace before accepting the change.
