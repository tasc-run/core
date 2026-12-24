# Core compatibility and app experiments

## Two native implementations

[Rust](../firmware/cores/rust/lib.rs) is the reference implementation. [TinyGo](../firmware/cores/tinygo/core.go) is experimental. Both implement the same [driver interface](../firmware/main/core.h). Boot state, commands, navigation, note validation and persistence decisions run inside the selected implementation. The shared C adapter handles UART, rendering and ESP-IDF calls. This replaces the earlier experiment that swapped two input functions.

### Local results

Measured on 24 December 2026 using ESP-IDF 6.1.1 and Espressif QEMU for ESP32-S3 in a Linux ARM64 container. Sizes are in bytes. Application size is the unpadded `tasc.bin`. Heap readings come from the firmware at Home.

| Core | Application | Free heap on first boot | With a saved note | ELF prefix |
| --- | ---: | ---: | ---: | --- |
| Rust | 300,480 | 268,212 | 268,052 | `94ce85de` |
| TinyGo | 299,664 | 268,212 | 268,052 | `358b5955` |

Both builds include the interpreter and both [Notes packages](../firmware/apps/). The measurements use the default Rust app before any access changes. On a separate test flash with stored permissions, free heap was 268,020 bytes before and after ten app switches on each Core. Peak usage during replacement remains unmeasured. The Rust Core uses `no_std`. The TinyGo Core uses neither a scheduler nor a garbage collector and checks its remaining external symbols before linking. Neither the stack high-water mark nor performance on a physical T-Deck Pro has been measured.

### Repeat the tests

From Workspace run `pnpm firmware:test`. The [host harness](../firmware/test/shell_test.c) tests both implementations against the same fake drivers, including unavailable storage, failed writes and mismatched readback. The [QEMU suite](../tools/emulator/smoke.mjs) verifies each image's ELF prefix and Core identity, serial commands, hardware-independent display, malformed input, soft restart and cold boot. It then boots four processes on one temporary image.

1. Rust starts with empty storage, sets the Go app to read only and writes a 47-byte UTF-8 note with the Rust app.
2. TinyGo verifies the bytes, screen and restriction. The Go app cannot clear the note until the test grants write access. It then writes a 512-byte note.
3. Rust verifies the complete note and clears it.
4. TinyGo verifies that the note has stayed deleted.

Each boot also checks the same navigation trace, comparing UART output and frame digests across implementations. The live heap screen is checked separately. No personal device image is mounted in this test.

## WebAssembly apps

The [two Notes modules](notes-wasm/) share an experimental interface. The ESP32-S3 executes their WebAssembly in QEMU. From Workspace, `pnpm firmware:apps` exercises both languages on both cores. Use `--core rust` or `--core tinygo` to select one. The suite locates the actual module bytes in the image, checks the active guest and call counters over UART and compares saved text and pixels across switches. The full firmware suite also links the interpreter to [fake storage](../firmware/test/notes_vm_test.c) inside Docker to test failed switches and commits.
