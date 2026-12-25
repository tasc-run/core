# Find Me

[Try the browser simulator](https://sim.tasc.run/core/?app=find-me) · [Device interface](../../docs/field-lab.md) · [Serial companion](../../tools/board/mesh/)

Find Me is an experimental, one-shot position broadcast to channel 0 of **one** selected mesh. It cannot contact emergency services. It has no dispatcher, monitored inbox, background beacon, automatic retry or proof that someone will respond. Treat exact coordinates on the channel as public. Use the simulator for practice.

## Try it without transmitting

1. Enable **Debug on** in **Field lab**. Choose Rome, London or Tokyo. No browser location access is requested.
2. Select **Msh** for Meshtastic or **MCo** for MeshCore. **Lat** and **Lon** show the two coordinates separately.
3. **Arm** (K) shows the exact latitude and longitude for review. **Esc** (X) cancels. Only **SOS** (S) from that review queues a message. The sample must still match and be under 30 seconds old. A repeated S cannot send again.
4. Choose **Deliver to B** or **Drop** under the corresponding network. **Log** looks up the latest transmission only if it was a location alert. A virtual peer receipt means that a simulation buffer accepted the text.
5. Switch to Device B under **Virtual cartridge**. Open **Mesh**, select the same protocol and read with **RX**. Repeat RX for each 16-character segment. The simulated text starts with `TEST SOS`. Turn debug off to discard both virtual networks.

## Physical path

The Rust app runs on either Core. It requests optional GNSS and LoRa and keeps no database. Its only radio path for physical testing is the [USB companion setup](../../tools/board/mesh/). Select a wired GNSS receiver or the [onboard receiver](../../firmware/drivers/gnss/) with `--onboard-gps`. Both require an external radio companion, a trusted host and separate, time-limited operator confirmation. The bridge checks the position again after confirmation. The SX1262 status probe cannot send messages. No device or over-the-air test has been performed.

The wire text for a real fix uses `SOS <latitude> <longitude>` in signed decimal degrees. Six decimal places describe the encoding, not measured accuracy. The serial adapter rejects test alerts and requires an exact match to the trusted receiver sample. A 'To radio only' result indicates a serial write. It says nothing about reception. Failure after a partial transmission leaves delivery uncertain.

## Reproduce

From the Core checkout, run

```sh
sdk/tasc build examples/find-me --output examples/find-me/build/find-me.tasc
cmp examples/find-me/build/find-me.tasc examples/find-me/dist/find-me.tasc
node --test simulator/core/peripherals.test.ts tools/board/mesh/bridge.test.ts
```

From Workspace run `pnpm firmware:field` with both compatible QEMU images already built. It uses disposable flash and synthetic input only.
