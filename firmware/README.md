# Tasc firmware experiment

ESP-IDF application for Espressif's ESP32-S3 QEMU target. This early build starts a serial shell, queries the heap, initializes the default NVS partition and renders a monochrome screen in RAM. The display, keyboard, radios and power circuitry of a physical T-Deck Pro are untested. The example uses a virtual 4 MiB flash layout. Keep it off physical devices. Follow the [first-board protocol](../docs/hardware/t-deck-pro.md) when a board becomes available.

## Run

With [Workspace](https://github.com/tasc-run/workspace/blob/main/docs/index.md#run-tasc-locally) checked out alongside Core, use `pnpm --dir ../../workspace firmware:test` from this directory. The Docker environment builds the application and checks a full UART session. For the graphical monitor run `pnpm --dir ../../workspace firmware:screen` and open [the QEMU screen](http://127.0.0.1:4178). Its commands update the same screen buffer as the serial console.

From this directory, check the portable shell with a C17 compiler and a POSIX shell.

```sh
sh test/run.sh
```

With the project's ESP-IDF 6.1.1 development environment and Espressif's [QEMU fork](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32s3/api-guides/tools/qemu.html) active, build and start a disposable emulator. Use the Workspace commands for persistent flash.

```sh
idf.py -D IDF_TARGET=esp32s3 build
idf.py qemu monitor
```

The generated configuration and `tasc.bin` application live under `build/`. Use the default build directory for both commands. The bootloader and partition table are separate outputs. Exit IDF Monitor with Ctrl+].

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
| `notes` | Open the note and read `NOTE ` followed by its hex-encoded UTF-8 bytes |
| `write Caffè` | Replace the note with a single UTF-8 line |
| `note set 410a42` | Write two lines, A and B. Use hexadecimal pairs for multiline notes |
| `note clear` | Remove the saved note |
| `splash` | Redisplay the boot wordmark |
| `frame` | Export the current screen without changing it |
| `reboot` | Request a software restart |

Run `down`, `open`, `frame`, then `back` to inspect About and return to the same selection. Each command needs its own line. The frame starts with `FRAME 240 320`, contains 320 rows of 60 lowercase hexadecimal digits and ends with `END FRAME`. Decode each row as 30 bytes, most significant bit first, left to right. One means ink, zero means paper. The 9,600-byte raster is independent of QEMU's optional graphics device.

## Boundaries

- [main.c](main/main.c) binds the portable [shell](main/shell.c) to UART0, the ESP-IDF app descriptor, heap, NVS and software reset. Host tests supply controlled inputs for success and failure cases. Only the emulator or a future board run can verify the ESP-specific path.
- [screen.c](main/screen.c) draws the shell pages. The [wordmark](main/wordmark.h) is a reserved Tasc brand asset. Regenerate it with `sh test/wordmark.sh` using ImageMagick and the sibling [Workspace artwork](https://github.com/tasc-run/workspace/blob/main/design-system/wordmark.svg), then inspect the diff. No image tools are needed to build.
- The shell has no application runtime, cartridge installer, physical display driver or update mechanism. The [Rust and Go guests](../experiments/notes-wasm/) run on the host. The browser simulator is a separate prototype.
