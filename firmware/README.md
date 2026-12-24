# Tasc firmware experiment

ESP-IDF application for Espressif's ESP32-S3 QEMU target. This early build starts a serial shell, queries the heap, initializes the default NVS partition and renders a monochrome screen in RAM. The display, keyboard, radios and power circuitry of a physical T-Deck Pro are untested. The example uses a virtual 4 MiB flash layout. Keep it off physical devices. Follow the [first-board protocol](../docs/hardware/t-deck-pro.md) when a board becomes available.

## Choose a Core

The reference implementation is [Rust](cores/rust/lib.rs). The [TinyGo implementation](cores/tinygo/core.go) is experimental. Both own the boot state, menu navigation, command dispatch, input validation, note edits, write decisions and readback verification. Each firmware binary links exactly one implementation through the [C interface](main/core.h). ESP-IDF and its drivers remain common.

Run these commands from the sibling Workspace checkout with Docker Compose installed.

```sh
pnpm firmware:screen
pnpm firmware:screen --core tinygo
pnpm firmware:emulate --core rust
pnpm firmware:test
```

In the [monitor](http://127.0.0.1:4178), choose the other Core to boot a new QEMU process. The monitor builds the target while the current device is running, closes the old process and reuses the saved NVS data. The active button reflects the identity reported over UART after a successful boot. A normal restart stays on that Core. Starting the service again defaults to Rust unless you specify a Core. The first compilation of each variant takes longer.

The monitor and terminal each use a private virtual device. A Core change on one does not change the other's note. The launcher checks the flash layout before updating an image. If booting a new Core fails during a monitor switch, the monitor attempts to restore the previous image and restart it. An unexpected QEMU exit stops the monitor.

## WebAssembly apps

Open Notes and save some text. In **Notes / WebAssembly**, switch from Rust to Go. The text and pixels stay the same. Edit the note in Go, restart the firmware and open Notes again. Every boot starts the Rust app on the chosen Core. The saved note belongs to the device.

Both images embed [two trusted modules](apps/) and a pinned [wasm3 interpreter](https://github.com/wasm3/wasm3/tree/28ecb9af6d2040e474a70f7cb7f43666740141fb) ([MIT](../LICENSES/wasm3-MIT.txt)). The [firmware adapter](main/notes_vm.c) validates each module, limits linear memory to one 64 KiB page and meters execution. The only imports are `tasc.note_read` and `tasc.note_write`. On every activation the app must reject invalid UTF-8, a control character and an oversized length before storage becomes available. A replacement must also load the current note exactly before the previous instance is released.

The Core validates commands and skips unchanged edits. For a change the firmware calls the guest's `save`. Its write import must match the pending bytes exactly once. Only a successful return permits an NVS commit. The guest then reads back the stored bytes through `load` and the Core checks the result. A guest failure cannot trigger a native write fallback.

Run `pnpm firmware:apps` from Workspace to test Rust and Go on both cores or add `--core tinygo` to test just that image. Node drives UART and checks the flash image. The ESP32-S3 executes the guest code. The optional [source rebuild and Node tests](../experiments/notes-wasm/) are separate.

### Packages and access

Each image embeds [two approved `.tasc` packages](apps/). The [loader](main/package.c) checks the format, ABI, requested permissions, lengths, app ID and digest before sending any bytes to wasm3. Each digest covers the header and module. The expected values come from the firmware build's reviewed allowlist. Inspecting a package does not install it or authorize it.

In the monitor, select **Read only** for Rust. Copying is still available. Editing and deletion are denied in firmware. Switch to Go to edit the same note, then return to Rust to see the updated contents with the restriction still in place. Select **Read & write** and confirm to restore editing. The local UART console can also change the policy. Keep it private.

Both bundled releases request reading and writing and initially retain both grants. The effective permissions are the intersection of the package request and the device grant. The Notes ABI requires reading. An app that only requests reading cannot be granted writing. The device saves each choice in the `app_access` NVS namespace under the package ID, bound to its digest. A changed digest or invalid record limits access to reading. If the device cannot confirm a policy update, the current instance falls back to reading and reports an error. Recheck the stored setting after reboot.

## Build and verification

With [Workspace](https://github.com/tasc-run/workspace/blob/main/docs/index.md#run-tasc-locally) alongside Core, use `pnpm --dir ../../workspace firmware:test` from this directory. It runs both host suites, boots both Xtensa images independently and alternates the cores on a single disposable flash. Passing `--core rust` or `--core tinygo` limits the QEMU run to that implementation and skips the cross-boot sequence.

For a host-only check use a C17 compiler, a POSIX shell, Cargo, Rust and Go with cgo. Both implementations link against the same fake drivers and test harness. The Go host build checks logic. Only the QEMU test exercises the TinyGo compiler and its Xtensa output.

```sh
sh test/run.sh
```

The [Docker image](../docker/firmware/) pins ESP-IDF 6.1.1, Espressif's [QEMU fork](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32s3/api-guides/tools/qemu.html), Espressif Rust 1.100.0.0 with Rust sources, TinyGo 0.45.0, Go 1.27.5 and Node.js. It primes the build cache for offline compilation. Inside that environment, the following commands start a disposable emulator. Use the Workspace commands for persistent flash.

```sh
idf.py -B build/rust -DTASC_CORE=rust build
idf.py -B build/rust qemu --qemu-extra-args='-nic none' monitor
```

Use `build/tinygo` and `-DTASC_CORE=tinygo` for TinyGo. Each build directory has its own generated configuration, `tasc.elf`, `tasc.bin`, bootloader and partition table. The GUI builds under `build/screen/<core>/`. Old generated configurations using the previous 6 KiB main stack are backed up as `sdkconfig.pre-wasm` and updated to 32 KiB. For custom builds set `CONFIG_ESP_MAIN_TASK_STACK_SIZE` to at least 32768. Exit IDF Monitor with Ctrl+].

The UART0 console prints the first eight hexadecimal characters of the application ELF digest, `tasc.`, the firmware version, the target, free heap in bytes and the NVS initialization result. Successful initialization leads to Home and `System ready.`. If NVS initialization fails the shell remains available with `System degraded.` and the error code. It does not erase the partition to recover.

## Notes

Open [the monitor](http://127.0.0.1:4178), choose **Open Notes**, type a note and choose **Save note**. Press **Restart firmware**, then open Notes again. To test a cold boot, run `pnpm --dir ../../workspace firmware:screen` again, refresh the page and reopen Notes. Save before restarting. The monitor only confirms a saved note after the firmware commits and reads it back.

The firmware stores a single note in namespace `notes`, key `text`, on the NVS data partition. It accepts up to 512 UTF-8 bytes including LF line breaks. The 1-bit preview displays eight 17-character rows in uppercase with Italian accents, substitutes `?` for unsupported glyphs and indicates overflow with dots. The editor retains the full text. Clear removes the key logically. Flash is unencrypted and deletion does not securely wipe previous bytes.

ESP-IDF regenerates the default QEMU flash image on launch. The [Node launcher](../tools/emulator/flash.mjs) supplies a private writable image with `--flash-file`. Workspace keeps `.qemu/screen.bin` and `.qemu/terminal.bin` separate from build products, the browser simulator and automated tests. The launcher preserves NVS across compatible firmware changes and refuses a different partition table or flash size. Stop the corresponding process before backing up these local files. Never commit or distribute them.

## Serial controls

Send lowercase commands followed by CR, LF or CRLF. Input is not echoed. Backspace and Delete remove a character. Non-note commands have a 23-byte limit. An invalid or oversized line is discarded through the delimiter.

| Command | Result |
| --- | --- |
| `help` | List commands |
| `up`, `down` | On Home, cycle through Status, About and Notes |
| `open` | Show the selected page |
| `home`, `back` | Return to Home, preserving focus |
| `status` | Refresh the heap reading and show the startup storage result |
| `app` | Report package ID, revision, request, effective access, Wasm size and guest counters |
| `app rust`, `app go` | Switch the Notes implementation without restarting the Core |
| `access read`, `access write` | Restrict the active package to reading or allow edits and deletion if requested |
| `notes` | Open the note and read `NOTE ` followed by its hex-encoded UTF-8 bytes |
| `write Caffè` | Replace the note with a single UTF-8 line |
| `note set 410a42` | Write two lines, A and B. Use hexadecimal pairs for multiline notes |
| `note clear` | Remove the saved note |
| `splash` | Redisplay the boot wordmark |
| `frame` | Export the current screen without changing it |
| `reboot` | Request a software restart |

Run `down`, `open`, `frame`, then `back` to inspect About and return to the same selection. Each command needs its own line. The frame starts with `FRAME 240 320`, contains 320 rows of 60 lowercase hexadecimal digits and ends with `END FRAME`. Decode each row as 30 bytes, most significant bit first, left to right. One means ink, zero means paper. The 9,600-byte raster is independent of QEMU's optional graphics device.

## Boundaries

- [main.c](main/main.c) supplies UART0, the ESP-IDF app descriptor, heap, NVS and software reset. The [adapter](main/shell.c) frames UART input and performs the selected Core's requested operations. A changed note requires a successful commit and matching readback before the Core reports success. A failed verification blocks further writes until reboot.
- [screen.c](main/screen.c) draws the shell pages. The [wordmark](main/wordmark.h) is a reserved Tasc brand asset. Regenerate it with `sh test/wordmark.sh` using ImageMagick and the sibling [Workspace artwork](https://github.com/tasc-run/workspace/blob/main/design-system/wordmark.svg), then inspect the diff. No image tools are needed to build.
- Only the two bundled Notes modules are supported. There is no installer, WASI, isolation guarantee for untrusted code, physical display driver or update mechanism. The browser simulator is a separate prototype.
