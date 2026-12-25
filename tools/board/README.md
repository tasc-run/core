# T-Deck Pro development unlock

The V1.0 and V1.1 development builds require protected device storage. The boot console uses native USB Serial/JTAG. GPIO43 and GPIO44 are reserved for GNSS. The host sets 115200 for terminal compatibility. The default operation handles **device boot only**. Add an explicit mode to mount a prepared microSD cartridge. A cartridge has its own recovery code. A device code does not unlock a cartridge or another device.

Use a trusted computer, firmware and private USB connection. The wire carries raw key material. Do not use a remote terminal, session recorder, shared serial bus or untrusted adapter. Verify USB routing, flash layout and memory mode for the exact board before connecting. Physical validation remains open in [Core #1](https://github.com/tasc-run/core/issues/1). This is a development interface pending an on-device unlock provider.

1. For a new device, generate **32 random bytes** in a password manager and keep the 64 hexadecimal digits in a separate backup. Use an independent code per device. Do not use a PIN or human-chosen password. No reset or recovery key is built in.
2. On macOS or Linux, close any other serial monitor. Reset the board, wait for the USB port to reappear, then run one command below from Core with the actual USB port in an interactive Node.js terminal.
3. The tool requests a fresh boot prompt using a random public challenge. It checks the response to avoid acting on a buffered prompt. The challenge does not authenticate the device. Wait for the hidden prompt, enter the device code and press Enter. The utility adds fresh system randomness and only reports success after both storage and system are ready. It never writes a code to a file or prints serial traffic.
4. To lock the device, power it off. Closing the utility does not itself lock a running device. Some adapters reset the chip when the port closes.

```sh
# Once, only on a blank development device
node tools/board/unlock.mjs --create /dev/cu.usbmodemEXAMPLE

# Subsequent boots
node tools/board/unlock.mjs --unlock /dev/cu.usbmodemEXAMPLE
```

A mode mismatch stops before the code is requested. First enrollment checks every byte of the NVS, apps, appdb, appblocks and organizer partitions for the erased value. The firmware authenticates the verifier it just wrote before publishing the marker. It refuses unmarked legacy data, incomplete enrollment or failed authentication. Stop and preserve the original flash for diagnosis in those cases. There is no automatic erase or conversion. Flashing firmware or changing the partition table is outside this tool.

## Mount and eject a cartridge

[Prepare a disposable FAT microSD card](../../firmware/drivers/cartridge/README.md) with a protected export named `TASC.SEC` in the root. Insert it before boot. Start with read-only access. Select exactly one option on either `--create` or `--unlock`.

```sh
node tools/board/unlock.mjs --unlock /dev/cu.usbmodemEXAMPLE --cart-ro
node tools/board/unlock.mjs --unlock /dev/cu.usbmodemEXAMPLE --cart-rw
```

1. Unlock the device first. The tool checks the boot inventory for bundled Notes and selects a bundled version if necessary. It does not install or replace packages.
2. Enter the **separate cartridge code** at the second hidden prompt. Reusing the device code is refused. Firmware reads the encrypted image directly from the card. Both modes select Calendar, Clock, Tasks, Notes, organizer records and the Calculator and Contacts databases. Calculator and Contacts still need their own installed apps to open the databases.
3. Keep the terminal open. This utility manages the mount and does not forward arbitrary shell input. For the optional [status-only radio test](../../firmware/drivers/gnss/) on a disposable read-only cartridge, type `radio` and press Enter. Type `eject` and press Enter after pending saves complete. Input remains hidden. At this prompt Ctrl+C or Ctrl+D also requests ejection.
4. Wait for **Firmware confirmed cartridge ejection**. This acknowledges logical ejection in the firmware. Power down the development board before physically removing the card. If the operation times out or fails, keep the card inserted and treat unconfirmed writes as uncertain.

If the terminal was interrupted while the device is still running, close other serial clients and request ejection without rebooting or entering either recovery code.

```sh
node tools/board/unlock.mjs --eject /dev/cu.usbmodemEXAMPLE
```

This command expects a live, awake protected session. It checks the protected-storage feature before requesting ejection. Opening a port can reset some boards, so the existing session is preferable. Unexpected resets, power loss and cable removal cannot guarantee orderly ejection. The utility does not provide a guest boot or handle on-device keyboard input.

Run the protocol tests with `node --test tools/board/session.test.mjs` from Core. They use simulated UART responses and never open a hardware port.
