# T-Deck Pro receiver and radio bench

These are experimental drivers for the V1.0 and V1.1 development targets. The [first-board checks](../../../docs/hardware/t-deck-pro.md) come first. Preserve the manufacturer's firmware and verify the actual memory and pin assignments before considering any write. QEMU images and UART fixtures must stay off the device.

## Three independent checks

1. **USB console.** Check that the private USB Serial/JTAG port enumerates and stays usable across a reset. Use [the protected boot utility](../../../tools/board/) on a trusted host. No GNSS or radio session starts at boot. Never provision device keys over the GNSS pins.
2. **GNSS.** After unlock, close other console clients. From Core run `node tools/board/gnss.ts /dev/cu.usbmodemEXAMPLE` with the actual USB port. The tool reports changes such as `gps=searching utc=none` and `gps=fresh utc=paired`. It never prints a position. Stop with Ctrl-C and confirm shutdown. The default is 38400 baud. Only for a known alternate configuration append `9600`. A silent receiver may have a different baud rate, disabled NMEA output, missing power or an antenna problem.
3. **Radio status.** Start a separate protected session with [a disposable read-only cartridge](../../../tools/board/#mount-and-eject-a-cartridge). At the mounted prompt type `radio` once. The driver temporarily powers the module, checks BUSY, issues [GetStatus](https://github.com/Lora-net/sx126x_driver/blob/master/src/sx126x.c) and releases the SPI device. Then type `eject`, check the acknowledgement and power down before removing the card. Remount and verify the fixture is intact. Stop on any cleanup failure.

| Response | Interpretation |
| --- | --- |
| ready | A plausible command status. It cannot identify the chip or prove RF operation. |
| unmounted | No suitable active SD volume and owned SPI bus. |
| busy | Module busy after power-up. No command issued. |
| io / invalid | Check rail, pin assignments and bus trace before retrying. |
| cleanup | Stop the test. Verify chip select, rail and bus ownership before reuse. |

No packet is transmitted or received by this probe. It does not configure frequency, power, TCXO or RF switching and never enables the LoRa capability. The radio modules differ between revisions. Keep [Mesh and Find Me](../../../tools/board/mesh/) on a separate configured companion. For Trail or Find Me with this receiver, use the bridge's `--onboard-gps` option in a separate run. Keep location broadcasting disabled during tests. No emergency service monitors the channel.

## Data path

The receiver uses UART1 RX only on GPIO44 (8N1), enable on GPIO39 and a floating, undriven GPIO43. USB Serial/JTAG uses GPIO19/20. The radio shares SPI2 with microSD and display. CS is GPIO3, BUSY is GPIO6 and radio enable is GPIO46. Compare the [V1.0 pinout](https://github.com/Xinyuan-LilyGO/T-Deck-Pro/blob/e3246046972716edd5f264a6047ba3572a851b23/examples/factory/utilities.h#L59-L114), [V1.1 pinout](https://github.com/Xinyuan-LilyGO/T-Deck-Pro/blob/02b3e82a64926a1d9f907f3b5538a40d1e48795c/examples/factory/utilities.h#L54-L109), [receiver initialization](https://github.com/Xinyuan-LilyGO/T-Deck-Pro/blob/02b3e82a64926a1d9f907f3b5538a40d1e48795c/examples/factory/peri_gps.cpp#L22-L45) and [integration manual](https://github.com/Xinyuan-LilyGO/T-Deck-Pro/blob/e3246046972716edd5f264a6047ba3572a851b23/hardware/mia-m10q-integration-manual.pdf). Rail shutdown does not clear backup power.

Core accepts checksummed GP/GN GGA quality 1 or 2. A matching active RMC supplies the date for automatic clock mode. Both sentences must agree on UTC second and coordinates. Dates use the Core range 2000–2099. Manual settings still take precedence. The [offline zone lookup](../../../docs/field-lab.md) can fall back to the saved offset. Invalid fixes withdraw coordinates. A repeated second does not renew the 30-second validity window. The driver drops UART backlogs and clears its sample on stop, read failure, sleep, sensor denial or 60 seconds without a bench status request or bridge poll. Starting again requires an explicit command. This is a development interface for a trusted host. Use synthetic data for all automated tests.

## Without a board

`sh test/run.sh` inside the firmware container exercises the receiver parser, injected GNSS lifecycle and mock SPI transactions. From Workspace, `pnpm firmware:field` replays NMEA into both QEMU cores after building the firmware. Raw console replay requires `debug on` followed by `debug nmea <sentence>`. This path always labels positions simulated and cannot coexist with an onboard or companion session. Use `debug off` to finish. Physical commands fail closed in QEMU.
