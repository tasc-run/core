# Core compatibility and app experiments

## Two native implementations

[Rust](../firmware/cores/rust/lib.rs) is the reference implementation. [TinyGo](../firmware/cores/tinygo/core.go) is experimental. Both implement the same [driver interface](../firmware/main/core.h). Boot state, commands, navigation, note validation and persistence decisions run inside the selected implementation. The shared C adapter handles UART, rendering and ESP-IDF calls. This replaces the earlier experiment that swapped two input functions.

### Local results

Measured on 24 December 2026 using ESP-IDF 6.1.1 and Espressif QEMU for ESP32-S3 in a Linux ARM64 container. Sizes are in bytes. Application size is the unpadded `tasc.bin`. Heap readings come from the firmware at Home.

| Core | Application | Free heap on first boot | With a saved note | ELF prefix |
| --- | ---: | ---: | ---: | --- |
| Rust | 173,312 | 381,796 | 381,632 | `015abdef` |
| TinyGo | 172,848 | 381,796 | 381,632 | `960e3e3d` |

The Rust build uses `no_std`. The TinyGo build uses neither a scheduler nor a garbage collector and checks its remaining external symbols before linking. These figures describe the current shell and Notes implementation. Neither the stack high-water mark nor performance on a physical T-Deck Pro has been measured.

### Repeat the tests

From Workspace run `pnpm firmware:test`. The [host harness](../firmware/test/shell_test.c) tests both implementations against the same fake drivers, including unavailable storage, failed writes and mismatched readback. The [QEMU suite](../tools/emulator/smoke.mjs) verifies each image's ELF prefix and Core identity, serial commands, hardware-independent display, malformed input, soft restart and cold boot. It then boots four processes on one temporary image.

1. Rust starts with empty storage and writes a 47-byte UTF-8 note.
2. TinyGo verifies the original bytes and screen, then writes a 512-byte note.
3. Rust verifies the complete note and clears it.
4. TinyGo verifies that the note has stayed deleted.

Each boot also checks the same navigation trace, comparing UART output and frame digests across implementations. The live heap screen is checked separately. No personal device image is mounted in this test.

## WebAssembly apps

The [two Notes modules](notes-wasm/) share an experimental interface. The TypeScript host runs on Node.js and the firmware handles persistence. After building the modules, test both languages against each firmware with `pnpm firmware:apps --core rust` and `pnpm firmware:apps --core tinygo` from Workspace. Device-side WebAssembly execution and a public SDK are future work.
