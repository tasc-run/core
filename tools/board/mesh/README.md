# USB companion bridge

Experimental development tool for an unlocked Tasc board and a separate Meshtastic or MeshCore serial companion on a trusted macOS or Linux computer. The bridge uses Node.js built-ins and the host's `stty`. It has only been checked with in-memory serial streams. Board reset behavior, radio interoperability, on-air operation and GNSS accuracy still need hardware validation.

**This is not an emergency service.** There is no dispatcher, delivery receipt, guaranteed range or automatic retry. Treat channel 0 as public. Anyone with channel access may read the message. The radio can add its configured name and independently advertise other data. Check its settings, channel, region and local rules before connecting.

## Run locally

From Core, first run the offline tests with the built Rust examples in `examples/{trail,mesh,find-me}/dist`. The tests never open serial ports.

```sh
node --test tools/board/mesh/*.test.ts
```

Use a dedicated companion with the serial client interface enabled. Configure it independently. Close any other serial client after [unlocking Tasc](../README.md). Use separate USB serial ports with no automatic reset on open. The examples below are templates. Replace the port names with your own.

### Optional installation on a fresh bench board

This separate command installs three Rust v1 packages on an unlocked board. Save any open draft first. It returns to Home between installs. No companion or GNSS port is opened.

```sh
node tools/board/mesh/install.ts --install-examples --tasc /dev/cu.usbmodemTASC
```

The installer checks all three local packages against the simulator's reviewed pins, app IDs, ABI, revisions and read-only permissions before opening the serial port. Each block needs a firmware acknowledgement. Existing packages are never replaced. A refusal stops the batch and leaves earlier installs in place. If these apps are already installed, skip this command. Starting the bridge never installs anything.

### Start the bridge

The first command is for macOS and the second for Linux.

```sh
node tools/board/mesh/bridge.ts --enable --protocol meshtastic \
  --tasc /dev/cu.usbmodemTASC --radio /dev/cu.usbmodemRADIO

node tools/board/mesh/bridge.ts --enable --protocol meshcore --consume-inbox \
  --tasc /dev/ttyACM0 --radio /dev/ttyUSB0
```

- An interactive terminal is required. Board and companion run at 115200 baud. Accepted paths are macOS `/dev/cu.usb…` and Linux `/dev/ttyUSB…` or `/dev/ttyACM…`. Symlinks and duplicate ports are refused.
- **MeshCore consumes the companion inbox.** Its sync command dequeues messages before the client can check the channel. The bridge discards private messages, unsupported formats and other channels. Use a dedicated test companion only. The CLI requires `--consume-inbox` to acknowledge this loss.
- Each transmission is a separate decision. Read the outgoing text on the private terminal and type the displayed challenge to send it once. Enter, timeout or interruption cancels. Avoid terminal logging and screen sharing. Received text, GNSS streams, radio configuration and serial diagnostics are never printed by the tool.
- Ctrl-C requests shutdown and `bridge off`. Serial settings are restored on normal exit. If a port disconnects or the process is killed, verify the board state and reset the session before reconnecting.
- A successful write means the OS accepted the bytes for serial output. It does not confirm that the radio accepted the payload or any peer received it. A failure after a partial write or a lost response leaves delivery uncertain. Never assume a resend is needed.

### Operate the firmware from the same terminal

Use the bridge terminal in place of a physical keyboard and display. Wait for each command to finish. The bridge serializes app input, GNSS updates and polling. It accepts a single pending command. Use `show` deliberately to reveal the current widget, including coordinates or private text. Input is visible on the terminal. The bridge keeps no command history or transcript.

| Command | Result |
| --- | --- |
| `launch trail` | Open Trail. Use `key R` to refresh, `key L` for latitude or `key O` for longitude. |
| `launch mesh` | Open Mesh. Select `key M` for Meshtastic or `key C` for MeshCore. Use `key R` to read. |
| `launch find-me` | Open Find Me. Select the same network, inspect coordinates with L or O, use K for review and X to cancel. R shows the last status. |
| `key N`, then `paste Hello` | Start a Mesh draft and append printable ASCII. The draft limit is 16 bytes. B deletes one character. |
| `key K`, then `show` | Review a Mesh draft. X returns to editing. |
| `key S` | In a reviewed Mesh draft or armed Find Me screen, request a send. The separate one-time host challenge is still required. In the Mesh inbox, S displays the previous send status. |
| `show`, `help`, `quit` | Display widget fields and key focus, list commands, or request shutdown. |

The command set excludes raw UART access, package changes, permission changes and other applications. A command acknowledgement only confirms that the firmware returned an app view. Inspect `show` for application-level errors. A physical panel and keyboard remain unverified.

## Optional receiver

Choose at most one receiver. Both options still require an external radio companion. No position is automatically forwarded to the radio.

- Add `--onboard-gps` to use the T-Deck Pro receiver at 38400 baud. For a receiver configured at 9600 baud add `--gps-baud 9600`. Core reads the receiver locally. After selecting the companion, the bridge requests `bridge onboard` or `bridge onboard 9600` and stops if Core refuses. A clean `bridge off` also stops the receiver.
- Add `--gps /dev/ttyUSB1` for a separate, read-only wired GNSS receiver. The default is 9600 baud. `--gps-baud` also accepts 4800, 38400, 57600 and 115200. The bridge forwards valid GP/GN GGA samples to Tasc over the local USB connection.

With the onboard receiver, the bridge requests a raw GGA sentence over USB using `bridge fix` only for an outgoing SOS with `--allow-sos`. It validates the sample against the host clock and proposed message before prompting, then reads and validates a second sample after confirmation. A missing, stale, malformed or changed position cancels the broadcast. The original deadline still applies. The challenge displays the proposed coordinates on the private terminal.

Position broadcasts from Find Me require **all** of the following.

1. An explicit receiver and `--allow-sos` at startup.
2. A checksummed GGA sample with fix quality 1 or 2 and UTC time less than 30 seconds old. Keep the host clock accurate. The sentence must include fractional minutes, up to seven decimals.
3. An exact match between the outgoing `SOS latitude longitude` and the most recently accepted coordinates, with six decimal places.
4. A separate local `SEND SOS` challenge before the sample expires, then a final live authorization from Core. Test SOS strings are blocked.

GGA includes no date or proof of receiver origin. A replay, simulator configured as a receiver or forged serial data can look like a current fix. Only attach a trusted physical receiver. The ordinary text filter rejects known SOS variants and common coordinate formats. It cannot identify every way of encoding a location in free text. Inspect each preview carefully.

## Protocol scope

Tasc selects one companion with `bridge 2` or `bridge 3`. The bridge waits for initialization before polling. It accepts only 1–48 printable ASCII bytes, skips oversized messages without truncation and passes received text to `bridge rx` as hex. MeshCore sender prefixes count toward the limit. The current board holds the latest incoming message. Rapid arrivals can replace unread text. Interactive confirmation pauses polling. A dequeued outgoing message is never retried. After consent, `bridge check` must succeed before the single write, then the bridge reports `bridge sent` or `bridge fail`.

Meshtastic uses the [streaming client API](https://meshtastic.org/docs/development/device/client-api/) and [ToRadio and FromRadio definitions](https://github.com/meshtastic/protobufs/blob/master/meshtastic/mesh.proto). It matches a configuration nonce, sends heartbeats and handles only decoded broadcast text on primary channel 0. The configuration stream may contain sensitive settings. Use a trusted local connection.

MeshCore uses the [Arduino serial envelope](https://github.com/meshcore-dev/MeshCore/blob/main/src/helpers/ArduinoSerialInterface.cpp), [companion protocol](https://github.com/meshcore-dev/MeshCore/blob/main/docs/companion_protocol.md) and [companion firmware queue](https://github.com/meshcore-dev/MeshCore/blob/main/examples/companion_radio/MyMesh.cpp). It accepts standard and v3 channel text. No direct messaging, BLE, TCP, raw LoRa, radio configuration changes or cross-network forwarding are provided.
