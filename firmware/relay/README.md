# Tasc Node · Wired relay bench

An ESP-IDF project for the generic ESP32-S3 UART0 console. The application reads one line at a time and sends replies back over the same serial connection. It uses the Rust or TinyGo [Core routing policy](../main/core.h). It has no radio driver, board pin configuration, provisioning, location sensor, network stack or persistent application state.

**Bench only.** A Heltec Wireless Stick Lite V3 with an ESP32-S3FN8 and a CP2102 USB bridge is a candidate for later testing. Confirm the exact board revision, UART wiring, flash geometry and recovery procedure first. No physical board has been tested. This is a generic 4 MiB emulator image. Keep it off physical devices, including the T-Deck Pro, which uses UART0 for GNSS.

## Build and verify

Start in [Workspace](https://github.com/tasc-run/workspace) with the matching Core checkout. Run `pnpm firmware:test` after changing the native policy to refresh both archives. Run `pnpm firmware:relay` to build and check both relay variants. The relay links the prebuilt `build/<core>/native/<core>/libtasc_core.a` directly. It does not rebuild that archive. The equivalent individual commands follow.

```sh
export TASC_BUILD_USER="$(id -u):$(id -g)"
docker compose run --rm --no-deps -T firmware sh -ec '
  idf.py -C relay -B /project/build/relay -DTASC_CORE=rust build
  idf.py -C relay -B /project/build/relay-tinygo -DTASC_CORE=tinygo build
  node /emulator/relay-smoke.mjs build/relay
  node /emulator/relay-smoke.mjs build/relay-tinygo
'
```

The test executables are `core/firmware/build/relay/relay.elf` and `core/firmware/build/relay-tinygo/relay.elf`. Ignore the generic flashing hints printed by ESP-IDF. The [smoke test](../../tools/emulator/relay-smoke.mjs) uses temporary QEMU flash, checks the bytes after every cold boot and removes the test images. It passes sealed device and witness reports from Link through two separate relay sessions. Link then opens both reports. It also checks denial, malformed lines, stale reports, duplicate IDs and a full cache.

## UART exercise

Run the following command from Workspace after building. Keep the terminal attached for interactive input.

```sh
export TASC_BUILD_USER="$(id -u):$(id -g)"
docker compose run --rm --no-deps firmware idf.py -C relay -B /project/build/relay qemu --qemu-extra-args="-m 16M -nic none"
```

Wait for `status off`. Enter one line at a time, waiting for the reply. The following example is a synthetic parser fixture with no valid authentication tag or personal data.

```text
status
enable R1
receive 5 0 111111111111111111111111111111110101000000000000000000000000000000000000000000000000000000000000000000000000000000000000
disable
status
```

Expect `status off`, `status R1`, `forward 5 1` followed by the identical hexadecimal string, then two `status off` replies. Exit QEMU with Ctrl+A then X. For the second hop, start a separate instance, enter `enable R2`, and replace the first word of the forwarded line with `receive`. Increase the age to account for elapsed time. The second hop returns `forward` with hop count 2. Sending that result to another relay must return `drop policy`.

## Serial contract

- UART0, 115200 baud, 8N1. Send printable ASCII with LF or CRLF. Overlong or binary input discards the entire line. Requests and replies are sequential.
- Boot starts with consent off. Only a trusted local operator should access the console. `enable R1` and `enable R2` select the bench label and enable forwarding. Both use the same policy. `disable` stops forwarding. Changing the label or toggling consent preserves replay protection. Reboot clears all RAM.
- `receive <age_seconds> <hops> <hex>` accepts unsigned decimal fields without leading zeros. Age must be below 900 seconds and hops must be 0 or 1. The input is a lowercase hexadecimal envelope of 60 or 125 bytes. The first 16 bytes are the report ID. Bytes 16–17 must be 01 01 for device reports or 01 02 for witness reports. Witness byte 30 must be 04. Offsets start at zero.
- Success returns `forward <age_seconds> <hops+1> <hex>`. The UART host is responsible for connecting relays, reporting elapsed time and associating the session. No coordinates are extracted. These checks cover shape and routing. A serial sender can forge metadata or consume cache slots. Only Link checks the sealed content.
- Failures return `drop command`, `drop format`, `drop policy` or `drop full`. Each relay keeps up to 32 IDs for 900 seconds from first acceptance, based on local uptime. A full cache refuses new IDs until an entry expires.
