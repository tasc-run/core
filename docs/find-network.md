# Tasc Find · Two local repeaters

[Open Find my device](https://sim.tasc.run/core/?app=finder) · [Choosing a board](https://docs.tasc.run/#find-relay) · [Tasc Node serial console](../firmware/relay/) · [Packet and trust model](https://github.com/tasc-run/specs/blob/main/docs/find-network.md)

A local experiment with five devices, two repeaters and one gateway. No real radio, cloud account, location sensor or external server is involved. The device screen uses native Tasc UI. The test panel stands in for the rest of the network.

## Enable the route

1. On an awake device with no cartridge, open **Settings → Find my device → Pair**. Select **Phone 1 → Request** in Tasc Link, then **Allow** on the device.
2. On the device, tap **Enable LoRa** or press **M**. This only enables the simulation. The phone cannot grant itself access.
3. In **Tasc Find · LoRa**, press **Send test signal**. Expect **R1 disabled**. Switch **R1** on and retry. Expect **R2 disabled**. Switch **R2** on and retry. With **Device GPS** and **Local mesh** selected, Link on E should display a synthetic device fix.
4. Choose **Witness only** and **Gateway offline**. Send, advance the clock by five minutes, then select **Reconnect**. Link shows B's last sample, including its age. B reports its own fix. The accuracy belongs to B and gives no bound on A's distance.
5. Send again, then advance by 15 minutes. An expired report disappears without delivery. Choose **R2 out of range** to test a broken radio path. The gateway cannot queue a packet it never received. **No fix** tests a device with no usable witness.
6. Disable R1 or R2 independently to withdraw forwarding. **Disable LoRa**, **Pause**, **Forget**, sensor restrictions, sleep and restarting end the local network session. Re-enabling starts with both repeaters off.

## Who sees what

| Node | Role |
| --- | --- |
| A | Missing Tasc. Encrypts a fresh sample or emits a disposable ID and public key. |
| B | Direct witness. Can submit a claim about its own location using that public key. |
| C | Declines participation. Supplies no location. |
| D | Unrelated Link session. Cannot open the encrypted report. |
| E | Owner's Link. Opens a valid envelope once and displays its source and age. |
| R1, R2 | Opt-in repeaters. Forward opaque reports up to the two-hop limit. |
| G | Optional gateway. Holds up to eight encrypted packets in volatile memory. |

For local mesh the path ends at E without G. With a gateway, only the last connection to E goes offline. The virtual clock advances manually, independently of Nearby's real-time pairing and ringing timers. The experiment issues a fresh ID for each signal and retains at most 32 unused tickets. Advance 15 minutes or restart if the pool is exhausted.

## Verify locally

From Workspace with the matching Core, Link and Gateway checkouts:

```sh
pnpm firmware:test
pnpm firmware:find
pnpm firmware:relay
```

The first command builds both native archives. The second runs eight separate protected ESP32-S3 QEMU profiles per Core with frozen input images. Each profile evaluates its own routing decisions. The third builds a separate [Tasc Node target](../firmware/relay/) twice and sends encrypted test packets over UART0. The relay firmware retains 32 recent IDs in RAM and starts disabled. Never flash the generic emulator image onto a board.

The interactive monitor uses a single running Core to evaluate the eight roles. The browser does the same with WebAssembly. In all three environments the host supplies the synthetic topology and clock. [Link](https://github.com/tasc-run/link/blob/main/docs/index.md#tasc-find) and [Gateway](https://github.com/tasc-run/gateway/blob/main/docs/index.md#tasc-find) run outside the firmware. No owner key or location enters the Core policy interface. The serial relay sees the opaque envelope and transport metadata.

## Energy model

This is a traffic comparison. Each simulated transmission uses `(packet bytes + 12) × 8` milliseconds at an illustrative 1 kbit/s. The model sums transmit and listening time across nodes at 3.3 V, 35 mA transmitting and 6 mA receiving. One direct three-transmission local route costs 245.2 mJ. The witness route adds a beacon and uses a larger envelope. Reconnecting to G adds no simulated LoRa transmission.

These figures exclude standby listening, GNSS, processing, Internet backhaul, real LoRa modulation and retransmissions. Do not size a battery or solar panel from them. No radio profile, hardware range, emergency delivery or unwanted-tracking protection has been validated.
