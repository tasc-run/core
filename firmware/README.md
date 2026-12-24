# Tasc firmware experiment

ESP-IDF application for Espressif's ESP32-S3 QEMU target. This early build starts a serial shell, queries the heap, initializes the default NVS partition and renders a monochrome screen in RAM. The display, keyboard, radios and power circuitry of a physical T-Deck Pro are untested. The example uses a virtual 4 MiB flash layout. Keep it off physical devices. Follow the [first-board protocol](../docs/hardware/t-deck-pro.md) when a board becomes available.

## Run

With [Workspace](https://github.com/tasc-run/workspace/blob/main/docs/index.md#run-tasc-locally) checked out alongside Core, use `pnpm --dir ../../workspace firmware:test` from this directory. The Docker environment builds the application and checks a full UART session. For the graphical monitor run `pnpm --dir ../../workspace firmware:screen` and open [the QEMU screen](http://127.0.0.1:4178). Its commands update the same screen buffer as the serial console.

From this directory, check the portable shell with a C17 compiler and a POSIX shell.

```sh
sh test/run.sh
```

With the project's ESP-IDF 6.1.1 development environment and Espressif's [QEMU fork](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32s3/api-guides/tools/qemu.html) active, build and start the emulator.

```sh
idf.py -D IDF_TARGET=esp32s3 build
idf.py qemu monitor
```

The generated configuration and `tasc.bin` application live under `build/`. Use the default build directory for both commands. The bootloader and partition table are separate outputs. Exit IDF Monitor with Ctrl+].

The UART0 console prints the first eight hexadecimal characters of the application ELF digest, `tasc.`, the firmware version, the target, free heap in bytes and the NVS initialization result. Successful initialization leads to Home and `System ready.`. If NVS initialization fails the shell remains available with `System degraded.` and the error code. It does not erase the partition to recover.

## Serial controls

Send lowercase ASCII followed by CR, LF or CRLF. Input is not echoed. Backspace and Delete remove a character. Invalid bytes or a line longer than 23 characters discard the entire command through its delimiter.

| Command | Result |
| --- | --- |
| `help` | List commands |
| `up`, `down` | On Home, cycle between Status and About |
| `open` | Show the selected page |
| `home`, `back` | Return to Home, preserving focus |
| `status` | Refresh the heap reading and show the startup storage result |
| `splash` | Redisplay the boot wordmark |
| `frame` | Export the current screen without changing it |
| `reboot` | Request a software restart |

Run `down`, `open`, `frame`, then `back` to inspect About and return to the same selection. Each command needs its own line. The frame starts with `FRAME 240 320`, contains 320 rows of 60 lowercase hexadecimal digits and ends with `END FRAME`. Decode each row as 30 bytes, most significant bit first, left to right. One means ink, zero means paper. The 9,600-byte raster is independent of QEMU's optional graphics device.

## Boundaries

- [main.c](main/main.c) binds the portable [shell](main/shell.c) to UART0, the ESP-IDF app descriptor, heap, NVS and software reset. Host tests supply controlled inputs for success and failure cases. Only the emulator or a future board run can verify the ESP-specific path.
- [screen.c](main/screen.c) draws the shell pages. The [wordmark](main/wordmark.h) is a reserved Tasc brand asset. Regenerate it with `sh test/wordmark.sh` using ImageMagick and the sibling [Workspace artwork](https://github.com/tasc-run/workspace/blob/main/design-system/wordmark.svg), then inspect the diff. No image tools are needed to build.
- The shell has no application runtime, cartridge installer, physical display driver or update mechanism. The browser simulator is a separate prototype. The host checks exercise navigation, serial framing, input rejection, reboot requests and storage failure behavior.
