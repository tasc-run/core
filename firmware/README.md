# Tasc firmware experiment

ESP-IDF application for Espressif's ESP32-S3 QEMU target. This early build starts a serial shell, queries the heap, initializes the default NVS partition and renders a monochrome screen in RAM. The display, keyboard, radios and power circuitry of a physical T-Deck Pro are untested. The example uses a virtual 4 MiB flash layout. Keep it off physical devices. Follow the [first-board protocol](../docs/hardware/t-deck-pro.md) when a board becomes available.

The [Tasc Node serial bench](relay/) is a separate, smaller ESP32-S3 build for testing the [Tasc Find](../docs/find-network.md) packet path. It starts with forwarding off and runs only in local QEMU.

## Protected local profiles

Use [Secure Storage](../docs/secure-storage.md) on the separate loopback monitor at port 4179. Both firmware cores protect private values and database pages. The firmware authenticates and rewrites the complete encrypted cartridge on a disposable FAT volume in PSRAM. A guest receives a disposable device in RAM. The regular devices on port 4178 stay unencrypted.

## Experimental T-Deck Pro builds

From [Workspace](https://github.com/tasc-run/workspace), select the PCB explicitly. Each combination uses a separate build directory under `core/firmware/build/`. These commands compile only. They never connect to a serial port or flash a device.

```sh
TASC_BOARD=tdeck-pro-v10 pnpm firmware:board --core rust
TASC_BOARD=tdeck-pro-v11 pnpm firmware:board --core tinygo
```

QEMU cannot exercise the physical USB console. Use separate UART fixtures to test the board boot policy with disposable flash. The fixtures share the USB challenge protocol and disable physical sensor attachment. Never flash a fixture. From Workspace, run this example for V1.0 and Rust. Substitute each PCB and Core as needed.

```sh
docker compose run --rm --no-deps -T firmware sh -ec '
  idf.py -B build/tdeck-pro-v10-rust-fixture -DTASC_CORE=rust -DTASC_BOARD=tdeck-pro-v10 -DTASC_UART_FIXTURE=ON build
  node /emulator/board-smoke.mjs build/tdeck-pro-v10-rust-fixture'
```

Both revisions support either Core at build time. They select [the microSD driver](drivers/cartridge/) in place of QEMU's disposable FAT disk. The 4 MiB development layout and quad PSRAM mode are assumptions pending inspection of the exact board. Octal memory conflicts with the assumed bus pins. Stop if the board differs. Protect the original firmware and follow the [first-board protocol](../docs/hardware/t-deck-pro.md) before considering any write.

The board requires protected storage and a trusted private USB Serial/JTAG connection. The [GNSS bench and radio status check](drivers/gnss/) are explicit opt-ins. Hardware validation is open on both PCBs. See [enrollment, mounting and ejection](../tools/board/). Use independent recovery codes. First enrollment requires all five data partitions to be blank. There is no automatic flash conversion, card formatting or physical hot-plug detection. Device unlock through the keyboard, display refresh and power management remain unverified.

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

On a fresh device, open Notes and save some text. In **Notes / WebAssembly**, switch from Rust to Go. The text and pixels stay the same. Edit the note in Go, restart the firmware and open Notes again. Boot prefers `notes-rust`, then the first runnable Notes app in slot order. The saved note belongs to the device.

Both images embed [two trusted modules](apps/) and a pinned [wasm3 interpreter](https://github.com/wasm3/wasm3/tree/28ecb9af6d2040e474a70f7cb7f43666740141fb) ([MIT](../LICENSES/wasm3-MIT.txt)). The [firmware adapter](main/notes_vm.c) validates each module, limits linear memory to one 64 KiB page and meters execution. The ESP32-S3 builds allocate Wasm pages in PSRAM, leaving internal memory available to validate a small replacement while the active editor remains open. Check the wasm3 reallocation hook and zero initialization when updating the pinned interpreter. Notes imports `tasc.note_read` and `tasc.note_write`. Both version 1 interfaces may also query `tasc.feature`. On every Notes activation the app must reject invalid UTF-8, a control character and an oversized length before storage becomes available. A replacement Notes guest must also load the current note exactly before the previous instance is released.

The Core validates commands and skips unchanged edits. For a change the firmware calls the guest's `save`. Its write import must match the pending bytes exactly once. Only a successful return permits an NVS commit. The guest then reads back the stored bytes through `load` and the Core checks the result. A guest failure cannot trigger a native write fallback.

Run `pnpm firmware:apps` from Workspace to test Rust and Go on both cores or add `--core tinygo` to test just that image. Node drives UART and checks the flash image. The ESP32-S3 executes the guest code. The optional [source rebuild and Node tests](../experiments/notes-wasm/) are separate.

### App Manager

From Workspace run `pnpm app:examples` and `pnpm firmware:screen`. Open [App Manager](http://127.0.0.1:4178/) in the monitor. The sample files live under `core/firmware/build/examples/`.

1. Choose `field-notes-v1.tasc`. Check the ID, revision, size, requested access and SHA-256. Inspecting the file leaves the device unchanged. Confirm **Install** only for a trusted file. The Rust guest starts immediately with read access to the shared note.
2. Close the dialog. Allow **Read & write** and save a note. Open App Manager and choose `field-notes-v2.tasc`. Confirm **Update**. The Go guest takes over without recompiling or rebooting. Verify that the note is unchanged and editing is disabled again.
3. Restart or switch Core, then use **Launch** to reopen the app. **Remove** uninstalls it and frees its slot. Removing the active app selects another runnable app if available. Removing the last app leaves the manager available. Reinstalling restores access to the saved note. To reinstall a removed factory app, generate its original file with `pnpm app:bundle` and install it as a local package.

`pnpm firmware:manager` exercises both images on disposable flash. Use `--core rust` or `--core tinygo` to select one. The suite also runs under `pnpm firmware:test`. It compares the firmware partition and ELF before and after the lifecycle, tests interrupted or incompatible updates, fills all eight slots and checks changes across Core switches.

### Timer

In App Manager select **Timer · Rust v1**, inspect its requirements and confirm **Install**. Close the dialog. Tap the preset arrows or use Up and Down. Start and pause with Open. Enable auto-save, change the preset, run for a few seconds and pause. Select **Timer · Go v2** and confirm **Update**. The saved progress survives, and the new release starts read-only. Switch Core and reopen Timer from Home. Removing the app deletes its private state.

The [event guest](../experiments/timer-wasm/) owns the countdown and gets elapsed seconds while the app is open. The C adapter supplies time and a native one-bit renderer. Leaving Timer pauses it. Auto-save commits on transitions and completion. A sudden loss of power can lose elapsed time since the last checkpoint. The two factory apps are still Notes. Timer needs installation on fresh flash.

### Calculator

Use the SQL2 runtime on both cores. In App Manager, inspect **Calculator · Rust v5** and confirm **Install**. Tap the grid, or move focus with the arrows and press Open. Try `6*7=` → `42`. Return Home and reopen Calculator from the fifth row. This row follows the active event app. Use App Manager to launch another installed app, such as Timer.

Choose **Enable saving** and confirm. Calculator requests `data.read` and `data.write`, but each installation and update starts read-only. Complete another calculation and check **Older**. Core stores the ten latest operations in a [private SQLite database](../docs/sqlite.md). The first write grant adds the `stats` table to a revision 4 database. The `history` table keeps its existing rows. **Older** and **Newer** use typed queries. Run `pnpm firmware:sqlite` from Workspace to test both frozen builds and print memory usage. Set `TASC_DB_STRESS=1` to add 100 saves per language and Core. The current operand and the separate 32-byte RAM clipboard do not persist.

Select **Calculator · Go v6** and confirm **Update**. Reboot, launch Calculator from App Manager and check **Older** for the saved result. The display starts at zero. Select **Enable saving** again to persist new operations or clear the saved history. Without this grant, changes stay in memory. Removal deletes the device-local database. The Rust and Go releases share the same app ID and schema.

For a [portable history](../docs/virtual-cartridges.md#take-calculator-history-to-another-device), install Calculator on A and B. Under **Virtual cartridge**, select **Calculator history**, insert and choose **Open Calculator**. A new insertion starts with read access. Enable saving to write to the cartridge. **Download SQLite** gives a standalone snapshot. Eject before changing devices, updating or removing a package. Local installation changes leave the cartridge intact. Run `pnpm firmware:portable-db` to check both Core orders.

The [SDK](../sdk/) can also install these [packages](../examples/calculator/) into a running local monitor. Use a fresh test flash and run these commands from Core.

```sh
sdk/tasc install examples/calculator/dist/calculator.tasc
sdk/tasc install examples/calculator/dist/calculator-go.tasc
```

From Workspace, run `pnpm firmware:widgets` with both compatible images already built. The [test](../tools/emulator/widgets.mjs) uses disposable flash and checks the firmware binary, ELF, pristine flash image and running firmware partition for changes. It compares native frames on Rust and TinyGo, including focus changes, calculations, error recovery, rejected layouts and relaunch. The test also removes Calculator and checks its absence after reboot. Physical input and e-paper behavior remain unverified.

### Virtual cartridges

Use **Virtual cartridge** in the local monitor to run Calendar, Clock and Tasks directly or choose a locally installed release with portable data. Select the note, agenda, Calculator history and Contacts independently. Eject before changing devices, switching Core, rebooting or modifying local packages. See [the A → B → A walkthrough](../docs/virtual-cartridges.md). Run `pnpm firmware:portable` in Workspace to test both directions without rebuilding.

### Calendar and Date & time

Open the [local monitor](http://127.0.0.1:4178/), choose **App Manager → Organizer** and install Calendar, Clock and Tasks. You can also download the packages from the running monitor at [calendar.tasc](http://127.0.0.1:4178/examples/calendar.tasc), [clock.tasc](http://127.0.0.1:4178/examples/clock.tasc) and [tasks.tasc](http://127.0.0.1:4178/examples/tasks.tasc). Check each release before installing it.

Open **Home → Organizer**. Each new release asks for category access. Choose **Allow** to edit records and receive reminders or **Read** to browse. **Settings → Preferences → App permissions** controls read, write and notification grants. Core keeps 32 shared records in a [system SQLite database](../docs/organizer-storage.md) even after a guest is removed. Use sample data only.

Set the virtual clock through **Settings → Date & time**. The monitor supplies a UTC sample and offers synthetic GPS fixes. Use `pnpm firmware:calendar` in Workspace after building both images. See the [Organizer guide](../docs/calendar.md) for scheduling, clock inputs, limits and tests.

### Contacts

In the [local monitor](http://127.0.0.1:4178/) on SQL3 firmware, install **Contacts · Rust v1**, choose **Enable saving** and launch the app. Press **N**, type `Ada`, press Enter, type `+00128` and press Enter again. Update to **Contacts · Go v2** and grant saving again. Restart on the other Core, launch Contacts and search for `128` with **F**. Use synthetic data only. Uninstalling clears the local address book.

For [portable Contacts](../docs/virtual-cartridges.md#take-contacts-to-another-device), install Contacts on both devices, select **Contacts database** before insertion and enable saving for each writable insertion. Run `pnpm firmware:portable-contacts` in Workspace to verify the round trip.

[See the controls and test commands](../examples/contacts/). `pnpm firmware:contacts` in Workspace checks both Cores on disposable flash with the existing binaries mounted read-only.

### Ledger

In App Manager install **Ledger · Rust v1** on a build supporting SQL3. Choose **Enable saving**. Select **8**, **Set**, **+1**, **1st**. The first balance on page eight should be `10000002251`. Update to **Ledger · Go v2** or switch Core, launch Ledger again and check page eight. Both guests use the same private file. A fresh VM opens on page one. Reopening the running VM preserves the cursor. For the [full paging test](../docs/sqlite.md#paged-access-with-ledger), run `pnpm firmware:pages` from Workspace with both images already built.

### Packages and access

Each image embeds [two approved `.tasc` packages](apps/). The [loader](main/package.c) checks the format, ABI, requested permissions, lengths, app ID and digest before sending any bytes to wasm3. Each digest covers the header and module. Bundled digests come from the build's reviewed allowlist. For local files the monitor sends the digest approved by the owner. A digest cannot authenticate the publisher. Keep the UART and the local monitor private.

In the monitor, select **Read only** for Rust. Copying is still available. Editing and deletion are denied in firmware. Switch to Go to edit the same note, then return to Rust to see the updated contents with the restriction still in place. Select **Read & write** and confirm to restore editing. The local UART console can also change the policy. Keep it private.

Both bundled releases request reading and writing and initially retain both grants. The effective permissions are the intersection of the package request and the device grant. The Notes ABI requires reading. An app that only requests reading cannot be granted writing. Bundled grants use the `app_access` NVS namespace. Local grants belong to the `app_store` record for the selected bank, ID and digest. Every installation and update resets access to read-only. An unconfirmed NVS change suspends edits and package changes until restart.

## Build and verification

With [Workspace](https://github.com/tasc-run/workspace/blob/main/docs/index.md#run-tasc-locally) alongside Core, use `pnpm --dir ../../workspace firmware:test` from this directory. It runs both host suites, boots both Xtensa images independently and alternates the cores on a single disposable flash. Passing `--core rust` or `--core tinygo` limits the QEMU run to that implementation and skips the cross-boot sequence.

For a host-only check use a C17 compiler, a POSIX shell, Cargo, Rust and Go with cgo. Both implementations link against the same fake drivers and test harness. The Go host build checks logic. Only the QEMU test exercises the TinyGo compiler and its Xtensa output.

```sh
sh test/run.sh
```

The [Docker image](../docker/firmware/) pins ESP-IDF 6.1.1, Espressif's [QEMU fork](https://docs.espressif.com/projects/esp-idf/en/v6.1.1/esp32s3/api-guides/tools/qemu.html), Espressif Rust 1.100.0.0 with Rust sources, TinyGo 0.45.0, Go 1.27.5 and Node.js. It primes the build cache for offline compilation. Inside that environment, the following commands start a disposable emulator. Use the Workspace commands for persistent flash.

```sh
idf.py -B build/rust -DTASC_CORE=rust build
idf.py -B build/rust qemu --qemu-extra-args='-m 16M -nic none' monitor
```

Use `build/tinygo` and `-DTASC_CORE=tinygo` for TinyGo. Each build directory has its own generated configuration, `tasc.elf`, `tasc.bin`, bootloader and partition table. The GUI builds under `build/screen/<core>/`. Generated configurations with the previous 6, 24 or 32 KiB main stack are backed up as `sdkconfig.pre-organizer` and updated to 40 KiB. The native wasm3 call limit is 32 KiB. The interpreter stack remains 8 KiB. Service actions have a separate 20 million unit fuel cap. Exit IDF Monitor with Ctrl+].

The QEMU UART0 console prints the first eight hexadecimal characters of the application ELF digest, `tasc.`, the firmware version, the target, free heap in bytes and the NVS initialization result. Successful initialization leads to Home and `System ready.`. If NVS initialization fails the shell remains available with `System degraded.` and the error code. It does not erase the partition to recover.

## Device capabilities

The [T-Deck Pro driver profile](drivers/) supplies the model, panel and supported features. QEMU exposes virtual keyboard, touch, a one-bit e-paper target, a timer and working storage. Use `feature epaper`, `feature monochrome`, `feature color` and `feature partial-refresh` to check the active adapter. The [App Manager](#app-manager) shows required and optional features before installation. Both cores reject incompatible apps before activation and check the same requirements on subsequent launches.

## System display

Open **Home → Settings**. Use **Text size** to choose 12, 14, 15 or 17 px and **Theme** to select System, Light or Dark. Tap the arrows or move with Alt+E and Alt+X and press Enter to cycle. The local monitor also accepts the four arrow keys. Back and Home return to the fourth row.

Firmware stores the version, size and theme together in the three-byte NVS blob `display/prefs`, independently of Notes and app permissions. Each change takes effect immediately and is read back after commit. **Not saved** warns that persistence is unconfirmed. Missing or invalid settings fall back to 15 px and System without erasing flash. System uses the normal one-bit frame and follows the monitor host palette. Dark inverts the frame in firmware. The panel and physical controls still need hardware tests.

Run `pnpm --dir ../../workspace firmware:ui` for a focused comparison. The check boots both cores on temporary QEMU flash and compares each complete frame with the WebAssembly build of the renderer. It covers splash, navigation at all four sizes, theme changes, edits, selection, access, save, reopen and clear. A shared-flash check reads the same preferences and note across Rust → TinyGo → Rust. For Status and About, the test supplies the firmware's measurements to the WebAssembly renderer. The live browser instead shows its own runtime and storage.

## Device and power

From Settings open **Device** to inspect five pages of supported, initialized and enabled services. Use **Power** for battery saver, sensor policy and simulated sleep. Core applies the [driver masks](drivers/) and keeps both preferences in a separate byte at `power/prefs_v1` in NVS. A failed read blocks sensors. If readback fails after a write the UI warns **Not saved**. A low battery (10% or less and unplugged) or manual saving blocks GNSS and IMU. The saver increases the idle serial polling interval from 200 ms to 1 s. QEMU has no battery reading. Sleep suppresses services until wake and does not enter physical deep sleep.

The [native controls](main/ui.md) draw into one logical bitmap. The [panel adapter](main/panel.md) streams it to UART one row at a time so the firmware can still replace a 64 KiB app without a second screen buffer.

## Notes

Open [the monitor](http://127.0.0.1:4178), choose **Open Notes**, type a note and choose **Save note**. Press **Restart firmware**, then open Notes again. To test a cold boot, run `pnpm --dir ../../workspace firmware:screen` again, refresh the page and reopen Notes. Save before restarting. The monitor only confirms a saved note after the firmware commits and reads it back.

The firmware stores a single note in namespace `notes`, key `text`, on the NVS data partition. It accepts up to 512 UTF-8 bytes including LF line breaks. The [Tasc UI renderer](main/ui.c) draws mixed case, accents, word wrapping, a caret, selections, state and controls. The view follows the caret. The [Tasc Terminal size table](fonts/) describes its four layouts. Changing the size or moving the caret only previews a draft. Save writes to flash. Clear removes the key logically. Flash is unencrypted and deletion does not securely wipe previous bytes.

The [Node launcher](../tools/emulator/flash.mjs) supplies a private writable image. Frozen sessions boot QEMU directly to prevent ESP-IDF from rebuilding the firmware on restart. Workspace keeps `.qemu/screen.bin` and `.qemu/terminal.bin` separate from build products, the browser simulator and automated tests. The launcher preserves NVS, packages and [database partitions](partitions.csv) across compatible changes. Upgrading from `appblocks` adds `organizer` in the final 128 KiB and saves a private `.pre-organizer` backup. Older layouts use `.pre-appblocks`, `.pre-appdb` or `.pre-apps` according to the original partition table. The first successful database write moves a legacy file into the [new store](../docs/sqlite.md#flash-and-recovery). Unexpected layouts, occupied spare space and an existing backup during migration block the change. Stop the corresponding process before backing up these files. Never commit or distribute them.

The [manager](main/app_manager.c) uses eight slots, including the two factory defaults. Each has two 68 KiB banks. A transfer writes only the inactive bank. The firmware rereads it, verifies the complete package, validates a candidate VM and restores the current note before committing and reading back one NVS record. A restart before commit keeps the prior selection. An unreadable installed package retains its slot for explicit removal. Removing an app writes a tombstone so factory defaults stay removed across boots. Removal is logical and does not securely erase old bytes.

Before an upgrade, finish the current edit. Large modules and Organizer may need to release the foreground VM to leave room for a candidate. For small event packages Core first tries to retain the current session. If the allocator cannot provide a contiguous Wasm page or code space, Core releases the foreground VM and tries once more. A rejected candidate can then reopen the previous bank with its saved state. Unsaved fields, the clipboard and a running stopwatch may be lost. An unconfirmed NVS commit requires a reboot.

## Serial controls

Send lowercase commands followed by CR, LF or CRLF. Input is not echoed. Backspace and Delete remove a character. Non-note commands have a 23-byte limit. An invalid or oversized line is discarded through the delimiter.

| Command | Result |
| --- | --- |
| `help` | List commands |
| `up`, `down` | Cycle through Status, About, Notes, Settings, the event app and Organizer on Home. Move between Settings rows or change a paused Timer preset |
| `open` | Open the selected Home page, advance a setting, activate a focused button or start and pause Timer |
| `left`, `right`, `up`, `down` in a grid | Move focus with wraparound |
| `key-54` | Send a declared button action by decimal ASCII code, here the digit 6 |
| `older`, `newer`, `recall` | Browse history or insert the selected result into the calculation |
| `erase-history` | Clear history. Saving must be enabled to persist the change |
| `copy`, `paste` | Exchange a number through the volatile device clipboard |
| `timer`, `reset` | Open the active event app or reset an open countdown to its preset |
| `event-status` | Read the active event app, its view and access state |
| `event-read`, `event-write` | Disable or enable auto-save if the current release requests write access |
| `settings` | Open Settings with Text size selected |
| `organizer`, `calendar`, `alarms`, `tasks` | Open the launcher, Calendar, Clock or Tasks. The last three require the corresponding package. |
| `notifications`, `preferences` | Review due reminders and history or change system preferences and app access |
| `org-left`, `open`, `org-right` | Activate the left, center or right Organizer action |
| `cal-type <text>`, `cal-bk` | Type into the current Organizer field or remove one character |
| `clock` | Open Date & time. See [time sources and test inputs](../docs/calendar.md#verify-locally). |
| `sync YYYY-MM-DD HH:MM`, `fixutc YYYY-MM-DD HH:MM` | Supply host or receiver UTC. The latter requires an enabled virtual fix. |
| `gps-rome`, `gps-london`, `gps-tokyo`, `gps-unknown`, `gps-off` | Choose a simulated position or withdraw the fix. |
| `left`, `right` | Adjust Settings, switch Device pages or activate a Power row |
| `device`, `power` | Open the inspector or energy preferences |
| `saver-toggle`, `sensors-toggle` | Toggle a preference on the Power page |
| `sleep`, `wake` | Enter simulated sleep from Home or Power, then wake to Home |
| `runtime` | Read page, selection, power flags, initialized feature mask and power persistence status |
| `text-prev`, `text-next`, `theme-prev`, `theme-next` | Select and adjust a row in Settings |
| `features` | Report the profile version, ID, supported and enabled masks in hex, then the model |
| `feature gnss` | Query one feature by name. Expect `enabled`, `unavailable` or `unsupported` |
| `prefs` | Report the active size, theme and storage result, for example `DISPLAY 15 system OK` |
| `home`, `back` | Return to Home, preserving focus |
| `status` | Refresh heap and stack statistics, show SQLite counters and report startup storage status |
| `app` | Report the active app, access and guest counters, then list installed IDs, revisions, requests and origins |
| `pm launch ID`, `pm remove ID` | Start or uninstall an installed package |
| `pm install ID SIZE DIGEST`, `pm update ID SIZE DIGEST` | Begin a transfer with total bytes and the 64 lowercase hex characters of the approved package digest |
| `pm data HEX` | Append one chunk of 1–384 bytes encoded as lowercase hex. Wait for each acknowledgement |
| `pm commit`, `pm cancel` | Verify and activate the candidate, or abandon the pending transfer |
| `ui SIZE` | Redraw the current page at 12, 14, 15 or 17 px. This temporary preview does not write preferences or change the note. |
| `ui SIZE START END HEX` | Preview a Notes draft with size 12, 14, 15 or 17 and UTF-8 byte offsets at character boundaries. Use `ui 15 0 0 -` for an empty draft, then `frame` to read it. |
| `app rust`, `app go` | Switch the Notes implementation without restarting the Core |
| `access read`, `access write` | Restrict the active package to reading or allow edits and deletion if requested |
| `notes` | Open the note and read `NOTE ` followed by its hex-encoded UTF-8 bytes |
| `write Caffè` | Replace the note with a single UTF-8 line |
| `note set 410a42` | Write two lines, A and B. Use hexadecimal pairs for multiline notes |
| `note clear` | Remove the saved note |
| `splash` | Redisplay the boot wordmark |
| `frame` | Export the current screen without changing it |
| `reboot` | Request a software restart |

Each manager command responds with `PM OK` or `PM ERROR <reason>` followed by `PM END`. Send a new transfer from the beginning after an error. A new installation requires a free ID. An update requires an existing ID and a higher revision.

Run `down`, `open`, `frame`, then `back` to inspect About and return to the same selection. Each command needs its own line. The frame starts with `FRAME 240 320`, contains 320 rows of 60 lowercase hexadecimal digits and ends with `END FRAME`. Decode each row as 30 bytes, most significant bit first, left to right. One means ink, zero means paper. The 9,600-byte raster is independent of QEMU's optional graphics device.

## Boundaries

- [main.c](main/main.c) supplies the USB or QEMU UART0 console, the ESP-IDF app descriptor, heap, NVS and software reset. The [adapter](main/shell.c) frames UART input and performs the selected Core's requested operations. A changed note requires a successful commit and matching readback before the Core reports success. A failed verification blocks further writes until reboot.
- [screen.c](main/screen.c) supplies firmware data to the shared [renderer](main/ui.c) and serializes the framebuffer. The [wordmark](main/wordmark.h) is a reserved Tasc brand asset. Regenerate it with `sh test/wordmark.sh` using ImageMagick and the sibling [Workspace artwork](https://github.com/tasc-run/workspace/blob/main/design-system/wordmark.svg), then inspect the diff. No image tools are needed to build.
- Install only trusted packages using the experimental Notes or event interfaces. Event apps include the countdown, button grids and [Organizer service clients](../examples/organizer/). There is no publisher authentication, WASI, isolation guarantee for untrusted code, physical display driver or remote updater. [System Core](../simulator/wasm/) runs the same reviewed event packages in a browser with separate local storage.
