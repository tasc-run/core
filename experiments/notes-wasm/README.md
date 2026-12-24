# One note, two guest languages

The firmware bundles two implementations of Notes compiled to WebAssembly. Both use the same experimental interface. A separate TypeScript test host can pass saved bytes to a fresh instance of the other language and check its result.

## Run

From Core, use Node.js 22.23.4 or current Node.js 24 LTS or newer. This command checks the source, compiler recipe and [packaged modules](../../firmware/apps/) against the SHA-256 manifest and exercises both modules on the host. A clean checkout needs no guest compilers for this check.

```sh
node experiments/notes-wasm/bundle.mjs
```

Use `pnpm --dir ../workspace firmware:apps` for the separate QEMU integration test. The emulated ESP32-S3 runs the bundled modules inside the firmware. This test uses temporary flash, separate from the monitor and terminal.

## Rebuild from source

The packaged versions used Rust 1.99.1 with the `wasm32-unknown-unknown` target, Go 1.27.5, TinyGo 0.45.0 and Binaryen 134.a. Put `rustc`, `go`, `tinygo` and `wasm-opt` on PATH or set `WASMOPT` to the optimizer path. A different toolchain can produce different bytes.

```sh
node experiments/notes-wasm/build.mjs
```

This compiles into the ignored `build/` directory, runs the same host tests there and compares the new hashes to the manifest. Digest checks alone cannot prove that a binary came from the listed sources. Rebuild independently when reviewing a change.

For intentional updates run `node experiments/notes-wasm/build.mjs --update`. This compiles and tests both guests before replacing the Wasm files and their source digests. It leaves the separate package allowlist unchanged. Follow the [package review steps](../../firmware/apps/#approving-bundled-changes) for changed modules, then run the bundle and QEMU checks again.

## Contract

- The guest exports `memory` and `buffer() -> i32`. The latter returns the offset of a writable 512-byte buffer. The host calls `_initialize` if exported.
- The host copies text into this buffer and calls `save(len: i32) -> i32`. Both examples validate the encoded length, UTF-8 and control characters. LF is permitted. Empty input clears the note.
- The guest imports `tasc.note_write(ptr, len)` and `tasc.note_read(ptr, capacity)`. Values are i32. The host copies bytes across the boundary and checks ranges. A return value of -1 indicates failure. A successful write returns the staged length. The firmware step must still confirm persistence.
- `load() -> i32` returns the number of bytes read into the guest buffer or -1 on failure. The host reads only that range.
- The test host loads only the two local examples. It has no WASI imports, application installation, resource metering or isolation for untrusted code.

The packaged Rust module is 1,259 bytes and the Go module is 1,596 bytes. Each build used an 8 KiB stack and started with one 64 KiB WebAssembly memory page. File size and initial linear memory exclude the host, execution engine and firmware.
