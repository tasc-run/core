# System Core in the browser

The [browser Core mode](https://sim.tasc.run/core/) runs the [Rust](../../firmware/cores/rust/lib.rs) and [TinyGo](../../firmware/cores/tinygo/core.go) implementations of the [firmware Core interface](../../firmware/main/core.h). Both export `tasc_identity`, `tasc_step`, `tasc_enabled`, `tasc_missing`, `tasc_power` and the [time and agenda services](../../docs/calendar.md). The two modules are compiled directly from the same sources used by the ESP32-S3 builds.

[The TypeScript driver](driver.ts) supplies one extra 64 KiB memory page for the state, input and draft buffers. The Core handles Home, Status, About, Notes, Settings, Date & time, Organizer, Device, Power, Sleep, Timer, menu selection, input validation and write confirmation. Both builds start with one 64 KiB page. Including the [offline time-zone table](../../docs/time-zones.md), Rust is 52,573 bytes and TinyGo is 52,676 bytes before transport compression. The Rust panic handler imports `env.abort`. TinyGo has no imports and needs initialization once per instance.

The driver assigns capability bits. Each Core uses unsigned 32-bit masks without storing device details. `tasc_enabled(supported, ready, allowed)` includes only bits set in all three masks. `tasc_missing(enabled, required)` returns the required bits that are absent from the enabled mask. In JavaScript, use `>>> 0` on each WebAssembly result to preserve the unsigned value when bit 31 is set.

Open **Settings** from Home. Use Up or Down to select **Text size** or **Theme**, then Left or Right to cycle through values. Open also advances the selected value. Back or Home returns to the Settings entry in Home. Both Cores send the same change requests to the driver, which applies the display preferences separately from the note.

Open **Device** to inspect the effective feature mask and **Power** to adjust the sensor and saver preferences. The driver stores only those two choices under `tasc.core.power.v1`. The selected Core recomputes policy on every change. The [panel adapter](../../firmware/main/panel.md) runs in a separate Wasm instance with its own retained image. Switching back to full frames, changing palette or waking forces a refresh.

The two engines share one note under `tasc.core.note.v1` in this origin's browser storage. The note can contain up to 512 UTF-8 bytes including line breaks. The driver writes only when asked by the active Core and returns the stored bytes for verification. An unsuccessful readback disables further writes until restart. A browser without storage access still supports navigation. Clearing a note is a logical edit. Use sample data on shared devices.

System Core loads reviewed WebAssembly packages independently of the selected Core. The [Timer host](../core/events.ts) handles countdowns and per-release save permission. The [widget host](../core/widgets.ts) runs Calculator, Ledger and Contacts with compiled TSX layouts. [Organizer](../core/organizer.ts) connects Calendar, Clock and Tasks to a shared agenda. The separate [profile demo](https://sim.tasc.run/) keeps its own storage.

Use [firmware under QEMU](../../firmware/) for the ESP32-S3 shell, installation of your own trusted packages through App Manager and flash persistence. Browser Core mode does not emulate ESP-IDF, a physical board, UART or NVS.

## Reproduce the binaries

From Core run the tests using Node.js 22.23.4 or newer. These tests use the checked-in binaries without downloading a toolchain.

```sh
node --test simulator/wasm/driver.test.ts
```

The recorded build used Rust 1.99.1 with the `wasm32-unknown-unknown` target, TinyGo 0.45.0, Go 1.27.5 and Binaryen 134.a on macOS ARM64. Use a full TinyGo release with its WebAssembly libraries. Set `WASMOPT` to the optimizer path if necessary. A separate Rust target sysroot and linker can be supplied with `RUST_SYSROOT` and `RUST_LLD`.

```sh
node simulator/wasm/build.mjs
```

This command compiles both implementations in a temporary directory, checks their identities and capability masks and compares the binaries and [SHA-256 manifest](sha256.json) with the tracked files. Different toolchains may produce different bytes. For an intentional change, run `node simulator/wasm/build.mjs --update`, review the source and artifact changes and rerun `node --test`. The manifest checks consistency with the source files and compiler recipe. It does not authenticate a publisher.

## SQLite on a virtual cartridge

The [SQLite bridge](sqlite.ts) loads [sqlite.wasm](sqlite.wasm) to read and write portable [Calculator history](../../docs/virtual-cartridges.md#take-calculator-history-to-another-device) and [Contacts](../../docs/virtual-cartridges.md#take-contacts-to-another-device). It runs the firmware's SQLite 3.55.0 image encoder and decoder with 1 MiB of fixed linear memory and no host imports. Calculator uses one 512-byte window and Contacts uses four, one at a time. Each database has its own 16 KiB image limit. Download either database while mounted or export the whole cartridge after ejection.

From Core, after building the QEMU development image, verify the checked-in binary with the following command.

```sh
docker run --rm --entrypoint node -v "$PWD:/src:ro" -w /src \
  tasc-local/firmware:dual-idf-6.1.1-sqlite-3.55.0 simulator/wasm/sqlite-build.mjs
```

[The recipe](sqlite-build.mjs) fetches two digest-pinned Debian build packages for the WASI headers, libc and LLVM compiler runtime. To regenerate, mount the checkout read-write and append `--update`. Check the source manifest and independent database tests with `node --test simulator/wasm/sqlite.test.ts`. SQLite is public domain. The module includes the wasi-libc and LLVM compiler-rt notices in its `tasc.notices` custom section.
