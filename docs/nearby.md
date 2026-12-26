# Tasc Link · Nearby

**Experimental, off by default.** Try [Find my device](https://sim.tasc.run/core/?app=finder) in the browser or open **Home → Settings → Find my device** in local QEMU. The screen belongs to Core and stays on the device when you move a cartridge. No package is required.

## Try two phones

1. Choose **Pair** (or **Pair phone**). A 60-second window starts. Under **Tasc Link · Nearby**, select **Phone 1** and press **Request**.
2. Check the phone number on the device. **Reject** is selected first. Choose **Allow** on the device. Leaving the screen before approval cancels the request.
3. On Phone 1, choose **Scan**, then **Ring** within 15 seconds. The browser can play a short repeating tone after a click. Press **Stop** on the device. The ring also stops after 12 seconds or when the scan expires, whichever comes first.
4. Switch to **Phone 2**. Try **Scan** and **Ring**. Both should be unavailable. Switch back to Phone 1 and choose **Move away**.
5. After 30 seconds, choose **Safety check** on Phone 2. A separation warning lets that phone ring the device to locate it nearby. It cannot scan as the owner. Phone 1 can select **Return** to end the warning. The short delay makes this scenario repeatable in tests.
6. On the device, **Pause** suspends discovery until **Resume**. **Forget** clears the association. Pair again with Phone 2 to test a change of owner.

An open request is cancelled when access is blocked. Sleep, battery saver and disabling sensors suspend an existing link. Re-enable access and resume explicitly. Cartridge sessions and guests cannot pair. A restart, profile switch or Core change clears the session. A cartridge never carries the phone association.

## Try a simulated LoRa route

After local approval, choose **Enable LoRa** on the device or press **M**. [Tasc Find](find-network.md) opens a separate local experiment with two optional repeaters. Pause or Forget also revokes this opt-in. The virtual phone alone cannot enable it.

## Local verification

From [Workspace](https://github.com/tasc-run/workspace), build both QEMU images once with `pnpm firmware:test`. Run `pnpm firmware:finder` to test the frozen images. The check compares the 240 × 320 monochrome frames with the WebAssembly renderer, tests the separation delay, restarts each device and checks guest isolation. It uses disposable profiles and verifies that the input images and executables have not changed. Run `node --test` in Core for the state transitions and deadline tests.

The [Link CLI](https://github.com/tasc-run/link/blob/main/docs/index.md#find-a-simulated-device) can play either phone against the ordinary local monitor. It receives a single result per request. The CLI has no audio output and the phone endpoint refuses protected sessions. Use the built-in panel for an unlocked protected device.

## What this proves

Rust and TinyGo own the same transition rules. The browser and firmware adapters supply elapsed time and virtual phone events. The two phone numbers are test inputs, with no identity check or persistent credentials. Anyone with local monitor access can play either role. No Bluetooth discovery, remote location, network enrollment or GPS collection occurs. The physical board build keeps this service unavailable.

A real implementation needs authenticated ownership, protected device keys, an audible alert verified on the board, power measurements and independent unwanted-tracking tests. Apple Find My and Google Find Hub remain [separate feasibility studies](https://github.com/tasc-run/specs/blob/main/docs/location.md#finding-a-lost-t-deck). For sharing test coordinates with a virtual mesh, see [Find Me](field-lab.md). Neither experiment calls for help.
