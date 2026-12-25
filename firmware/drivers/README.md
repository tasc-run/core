# Device profiles

Open [System Core](https://sim.tasc.run/core/) and expand **Device & display**. The header and **Home → About** identify the reference model. The feature lists describe the current session. A feature can belong to the board and still be unavailable here.

## What Core sees

[The driver profile](device.ts) describes the LILYGO T-Deck Pro family, its panel and the feature names that the board can support. The board revision is unknown. The [manufacturer's documentation](https://wiki.lilygo.cc/products/t-deck-series/t-deck-pro/) and [revision notes](https://github.com/Xinyuan-LilyGO/T-Deck-Pro/blob/02b3e82a64926a1d9f907f3b5538a40d1e48795c/readme.md#L15-L21) guide this initial profile. Do not infer a light sensor, audio or a cellular modem from the family name. Physical validation is [open](https://github.com/tasc-run/core/issues/1).

The [C adapter](../main/capabilities.c) and [browser adapter](../../simulator/profile.ts) pass three masks to Rust or TinyGo. The HTML cartridge prototype implements the same rule locally.

- **Supported** lists features that the selected profile describes.
- **Ready** lists services that the current driver can actually provide.
- **Allowed** restricts the session by system policy. The default allows every known feature.

Core computes `enabled = supported & ready & allowed` and `missing = required & ~enabled`. A failed storage startup or unconfirmed firmware write disables storage until reboot. A denied app write grant leaves storage enabled.

| Adapter | Ready when storage works |
| --- | --- |
| Browser Core and local ESP32-S3 QEMU | Virtual display, keyboard, touch, persistent storage and timer |
| Browser Cartridges | The same services plus the host clock |

The local firmware monitor sends virtual input over UART. Its flash and the browser's storage are separate. The [manufacturer's reference specifications](https://wiki.lilygo.cc/products/t-deck-series/t-deck-pro/#product-parameters) describe the physical ESP32-S3, its memory and power system. These values do not set the QEMU flash size or the amount of memory available in a browser. None of the emulators measures physical sensor values.

## Display capabilities

[LILYGO](https://wiki.lilygo.cc/products/t-deck-series/t-deck-pro/#product-parameters) identifies a 3.1″ GDEQ031T10 e-paper panel and CST328 touch controller. [Good Display](https://www.good-display.com/product/959.html) lists black and white, up to four gray levels and partial refresh. The portrait layout is 240 × 320. The simulator and QEMU render full 9,600-byte frames with one bit per pixel. The browser palette can invert the two tones. No physical panel or refresh timing has been validated.

Declare `display` plus the properties an app needs. The simulated target enables `epaper`, `monochrome` and virtual `touch`. The logical image has two tones. `grayscale` is unavailable. `partial-refresh` is enabled only with **Partial preview** in System Core. `color` is unsupported. An app that requires color cannot start here. An app that declares it optional can check `tasc.feature(1 << 15)` and fall back to text and patterns.

**Settings → Device** reports each capability. **Settings → Power** can temporarily deny sensors without losing their initialization state. Battery saver disables GNSS and IMU. A manually blocked sensor stays blocked when the battery recovers. Simulated sleep also masks radios, clock and timer. Only manual saver and sensor switches persist.

## Hardware lab

Expand **Hardware lab** below **Device & display**. The controls affect this browser tab only. Reload or choose **Reset simulation** to remove the overrides. The lab never queries the host's location, battery or network.

- Set **Battery** to **5%** or **Charging** and toggle the virtual Wi-Fi link. Watch the readout and the simulated entries in the feature list. Going offline changes the virtual link only.
- Choose **Fix** to supply a synthetic GNSS sample at 0°, 0°. **Lost signal** keeps the receiver available without a position. **Blocked** under sensor policy removes GNSS access even when the receiver is ready.
- Set storage to **Full** or **Unavailable** to withdraw writable storage. In [Cartridges](https://sim.tasc.run/) you can keep a draft in memory. Restoring storage never commits it automatically. Edit the note again to save it. A virtual override cannot restore access if the browser actually denies it.
- Disable the timer service to exercise the missing requirement. Choose a delay for a slower display preview. These timings are test inputs. Both physical refresh times remain unknown.
- In Cartridges, insert **Focus**, start Timer and select **Eject**. The timer pauses and Home offers only system tools. Reinsert a cartridge to restore its apps. The prototype uses an in-memory slot, with no physical hot swap or firmware cartridge reader.

- **Buttons** and **Trackball** in System Core simulate optional input adapters. Bits 17 and 18 are absent on the baseline profile. Turn off touch to exercise alternate navigation.
- **Partial preview** in System Core sends the smallest changed rectangle. Five partial updates trigger a full frame on the next change. Physical timing remains unknown.

## What an app sees

A [v1 manifest](../apps/rust.json) declares `requires` and `optional`. Missing requirements block activation. Missing optional features let the app continue with a fallback. The firmware checks again before running a module, independently of the monitor. Previous working releases and their data survive a rejected update.

A v1 guest can import `tasc.feature(i32) -> i32`. Pass a **single bit mask** such as `1 << 8` for GNSS. The result is 1 only for a declared and currently enabled feature. Zero, multiple bits, undeclared features and unavailable services return 0. A positive result grants neither access to the shared note nor a sensor reading. The [Timer manifest](../apps/timer.json) uses the event ABI and requires a display, private storage and timer service.

[Field lab](../../docs/field-lab.md) supplies an opt-in GNSS and radio adapter for event apps. The same interface is used by the experimental [USB companion bridge](../../tools/board/mesh/). The bridge requires separate radio hardware. The [onboard receiver and radio probe](gnss/) use the same capability gates. Only a configured companion enables real radio messaging. Physical validation remains open.

In the serial console, try `features`, `feature display` and `feature gnss`. The current QEMU adapter reports `enabled` for display and `unavailable` for GNSS. Unknown names return `unsupported`.

## Extending the driver

Keep the bit positions in [device.ts](device.ts) stable and append new names only. Implement `BoardProfile` for a new target. Describe CPU and memory, panel geometry and refresh, input, power, radios and sensors. Leave unverified values null. The `supported` subset defines what can be enabled. Supply a readiness mask from the adapter after initializing each service. Keep board checks out of app code. The [output adapter](../main/panel.md) fits a two-tone frame to the target, packs pixels, rotates the image and maps input back to logical coordinates. A new board still needs an initialized driver and legibility tests.

From the Core repository, regenerate and verify the C header and run the cross-language checks.

```sh
node firmware/drivers/build.ts --update
node firmware/drivers/build.ts
node --test
sh firmware/test/run.sh
pnpm --dir ../workspace firmware:test
```

The last command uses Docker and disposable QEMU flash for both cores. See [the package contract](../apps/) for packing and inspection.
