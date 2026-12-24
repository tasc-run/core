# Notes packages

The [Rust](../../experiments/notes-wasm/notes.rs) and [Go](../../experiments/notes-wasm/notes.go) implementations of Notes are MPL-2.0 firmware inputs. Each WebAssembly module has a JSON manifest with an app ID, positive revision, ABI and requested permissions. Both request `notes.read` and `notes.write`. To package a read-only variant, declare only `notes.read`. The firmware controls the effective grant.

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

`inspect` verifies the header, lengths and SHA-256 trailer. It validates the Wasm module and checks import and export names and kinds without executing it. The firmware checks function signatures on activation. A digest covers the canonical 48-byte header and the module. Anyone can recompute it, so it cannot prove the identity of a publisher.

## Test a local release

The examples command verifies the bundled inputs before packaging their modules as `field-notes-v1.tasc` (Rust) and `field-notes-v2.tasc` (Go). Use the [App Manager](../#app-manager) to install v1 and update it to v2. Both files implement the same shared Notes interface. The number in the manifest determines the revision regardless of the filename.

For your own build, give the app a distinct ID in a copy of the JSON manifest, pack the compatible module and inspect the output. For updates, keep the same ID and increase the revision. Local installations require the owner's approval in the monitor and leave the build inputs and allowlist untouched. Only install code you trust. Each installed app can read the entire note.

## Approving bundled changes

The [source and module digests](sha256.json) cover the two source files, compiler recipe and binaries. Separately, [trusted.json](trusted.json) pins the two approved package digests. The firmware build runs `bundle`, which checks both manifests and packages against the approved IDs and digests before writing `rust.tasc`, `go.tasc` and `trusted.h` to its build directory. Repeated runs leave matching outputs unchanged.

For intentional changes, review the [build and verification instructions](../../experiments/notes-wasm/README.md), increase the affected revision and check the requested permissions. Rebuild independently, pack and inspect the new module. Update the reviewed digest in `trusted.json` explicitly. Run `node --test test/package.test.ts` from Core and `pnpm firmware:test` from Workspace before accepting the change.
