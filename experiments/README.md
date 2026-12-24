# Notes experiments

The two experiments answer separate questions. The native run compares the same part of a firmware image. The WebAssembly run tests whether apps in two languages can exchange a note through a common host interface.

## Native firmware

Local results on 24 December 2026 using ESP-IDF 6.1.1 and Espressif QEMU for ESP32-S3. The application size is the entire unpadded `tasc.bin`, in bytes. Heap is the free heap reported at Home in bytes.

| Input validation and hex decoding | Application | Change from C | Free heap on first boot | With a saved note | ELF prefix |
| --- | ---: | ---: | ---: | ---: | --- |
| C | 171,440 | 0 | 382,292 | 382,128 | `5ba694bb` |
| Rust | 172,336 | +896 | 382,292 | 382,128 | `86d1db9a` |
| TinyGo | 172,160 | +720 | 382,292 | 382,128 | `b611f33c` |

All three builds passed the same UART test. A multiline note containing accented letters, an emoji and the literal line `reboot` survived software reset and replacement of the QEMU process. Both the UTF-8 bytes and the 240 × 320 screen matched. The test also rejected malformed inputs without replacing the note, reopened a 512-byte edit and verified deletion on a third boot.

Only validation and hexadecimal decoding change. The shell, rasterizer, UTF-8 code point reader used for drawing, storage calls and ESP-IDF drivers are shared C code. The C validator reuses that reader. Rust uses `no_std`. TinyGo uses neither a scheduler nor a garbage collector here. None of these measurements estimates the footprint of a complete OS, a full Go runtime, peak stack, board power consumption or hardware latency.

### Repeat the comparison

Run from the Core checkout with Docker, Node.js 22.23.4 or newer and the selected local toolchain. The runner stages sources under `experiments/notes-native/build/` and creates a new temporary flash for each test. No physical device or personal flash file is mounted.

```sh
docker build -t tasc-local/firmware:idf-6.1.1 docker/firmware
node experiments/notes-native/compare.mjs c
node experiments/notes-native/compare.mjs rust
node experiments/notes-native/compare.mjs tinygo
```

- The Rust run used [Espressif's Xtensa compiler v1.100.0.0](https://github.com/esp-rs/rust-build/releases/tag/v1.100.0.0) with matching Rust sources. Select that toolchain for Cargo and rustc. The runner builds `core` for `xtensa-esp32s3-none-elf` and links a static library.
- The TinyGo run used TinyGo 0.45.0 and Go 1.27.5. The runner compiles LLVM IR for `esp32s3-generic`, uses TinyGo's Clang and the IDF linker to isolate the two exported functions and checks for unresolved symbols.
- Both alternatives cross the C ABI with caller-supplied buffers. The tests cover the input contract. Both retain unsafe code at the buffer boundary.

## WebAssembly applications

The [two Notes modules](notes-wasm/) share a small experimental interface. The local host is written in TypeScript and runs on Node.js. The firmware remains responsible for persistence. Device-side WebAssembly execution and a public SDK are future work.
