# Field lab

The same event apps run against a tab-local test driver and the firmware driver shared by the Rust and TinyGo cores. Device capabilities come from the [board profile](../firmware/drivers/). The host supplies samples and radio queues. No app needs a GPIO number, serial descriptor or network credential.

## Try two devices

Use synthetic data in the unencrypted simulator. Keep both devices in one browser tab.

- [Pack](../examples/pack/) stores up to 16 items in private SQLite. In firmware choose **Enable saving** after installation or an update. [Units](../examples/units/) calculates offline without saving the input. Both accept physical keyboard shortcuts and paste.
- [Trail](https://sim.tasc.run/core/?app=trail) shows a single coordinate at a time. In **Field lab**, choose **Debug on** and a sample city. Try **Lost**, **Expired**, **Off** and **Hardware lab → Sensor policy → Blocked**. Restore access and request a fresh fix.
- [Mesh](https://sim.tasc.run/core/?app=mesh) sends short channel messages. On A choose M or C, press N, type a message, review with Enter, then press S. A queued message is still local. Use **Deliver to B** or **Drop**. Under **Virtual cartridge** switch to B, reopen Mesh, select the same protocol and read with R. The latest incoming message replaces the previous one. There is no forwarding between networks.
- [Find Me](../examples/find-me/) adds a one-shot coordinate review. The browser only generates test messages. Choose **Debug off** to clear the virtual radios. The public simulator never opens a serial port.

Debug starts off. Firmware has mutually exclusive virtual and USB companion modes. Each radio has one volatile outgoing slot with a 30-second timeout, one latest incoming message and a sequence number. No location history is written by these examples. An unlocked display, computer clipboard, terminal or serial cable may expose text. The monitor filters guest frames and serial payloads from diagnostics. Do not retain raw transcripts.

## Device import for event apps

A version 1 package may declare `gnss` or `lora` as optional features and import `tasc.device(service, field, value) -> i32`. Arguments are signed i32. The guest must also pass the normal capability checks. A declaration alone cannot enable a driver. Keep the port disabled unless all installed packages are trusted. The session enables access for apps declaring the corresponding feature. There is no per-app consent dialog for reading the latest radio message.

| Service | Field | Result or operation |
| --- | --- | --- |
| 1 · GNSS | 0 | 0 off, 1 searching, 2 fresh, 3 expired, 4 blocked |
| 1 | 1, 2 | Signed latitude and longitude in microdegrees. Unavailable coordinates return INT32_MIN. Check status and both ranges. |
| 1 | 3 | Source 0 absent, 1 synthetic, 2 serial receiver |
| 2 · Meshtastic or 3 · MeshCore | 0 | 0 off, 1 virtual, 2 serial companion, 4 blocked |
| 2 or 3 | 1–16 | Byte from latest incoming message, with value 0, 16 or 32 as the segment offset. Zero terminates text. |
| 2 or 3 | 17 | Incoming sequence, zero if empty |
| 2 or 3 | 18, 19 | Latest transmission status. Field 19 returns zero for ordinary text. Values are 0 none, 1 queued, 2 serial write, 3 virtual receipt, 4 failed. |
| 2 or 3 | 32, 33 | Stage printable ASCII bytes using field 32. Commit with field 33 and exact length, 1–48 bytes. Only the S key event can stage and request a single send. Only return value 1 means success. |

Use zero for unused values. The host discards staged bytes after an invalid frame or failed event. [Trail](../examples/trail/) and [Mesh](../examples/mesh/) contain both Rust and Go bindings. The isolated SDK preview has no peripheral driver and reports off.

## Repeat the checks

After a generic runtime update, build both QEMU images once in Workspace with `pnpm firmware:test`. Run `pnpm firmware:travel` and `pnpm firmware:field` against those frozen images. The latter uses two independent protected profiles, virtual message transfer, simulated GGA/RMC replay, clock and zone checks, rejection of physical board commands and serial GGA samples. It deliberately invalidates alerts on both sides of the simulated serial poll. No test opens hardware or emits RF.

In the local QEMU monitor install the packages from App Manager. Enable the virtual radio, select a GPS sample, then refresh the app. The automated test relays messages between separate QEMU processes. In a raw development console `debug on`, `gps-rome`, `debug status` and `debug off` exercise the source and policy without printing the coordinates in the status response.

The terminal tools can install the three pinned field examples on a fresh bench unit and send app actions over the same UART that carries the companion commands. Use `show` only on a private terminal. Do not retain location output.

For physical validation use the [first-board protocol](hardware/t-deck-pro.md) and [external USB companion instructions](../tools/board/mesh/). This is an experimental path for trusted bench equipment. The [T-Deck Pro bench](../firmware/drivers/gnss/) includes a receive-only GNSS driver, automatic UTC from paired GGA/RMC and a status probe for the onboard radio. The probe never enables mesh messaging. A separate radio companion is still required. No service monitors this channel for distress calls.
