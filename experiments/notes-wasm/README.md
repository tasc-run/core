# One note, two guest languages

These small Rust and Go examples exercise the same interface from a TypeScript test host. The host can run either module, hand the saved bytes to a fresh instance of the other language, and check its result. The examples use one note and one trusted test host. This interface is experimental.

## Run

Use Rust with the `wasm32-unknown-unknown` standard library, TinyGo with `wasm-opt`, and Node.js 22.23.4 or newer. From Core run the following.

```sh
node experiments/notes-wasm/build.mjs
node experiments/notes-wasm/verify.ts
```

Once both examples have built, use `pnpm --dir ../workspace firmware:apps` to test against the emulated ESP32-S3. Node executes the modules in Docker. It stages the bytes from the guest, sends the write over UART and checks the firmware acknowledgment. Each read starts with the note restored by a new QEMU process using the same temporary flash. This test never uses the monitor's or terminal's saved notes.

## Contract

- The guest exports `memory` and `buffer() -> i32`. The latter returns the offset of a writable 512-byte buffer. The host calls `_initialize` if exported.
- The host copies text into this buffer and calls `save(len: i32) -> i32`. Both examples validate the encoded length, UTF-8 and control characters. LF is permitted. Empty input clears the note.
- The guest imports `tasc.note_write(ptr, len)` and `tasc.note_read(ptr, capacity)`. Values are i32. The host copies bytes across the boundary and checks ranges. A return value of -1 indicates failure. A successful write returns the staged length. The firmware step must still confirm persistence.
- `load() -> i32` returns the number of bytes read into the guest buffer or -1 on failure. The host reads only that range.
- The test host loads only the two local examples. It has no WASI imports, application installation, resource metering or isolation for untrusted code.

Rust 1.99.1 produced a 1,259-byte module. Go 1.27.5 with TinyGo 0.45.0 produced a 1,596-byte module. Each build used an 8 KiB stack and started with one 64 KiB WebAssembly memory page. File size and initial linear memory exclude the host, execution engine and firmware.
