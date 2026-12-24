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
| Browser Core and local ESP32-S3 QEMU | Virtual display, keyboard, touch and persistent storage |
| Browser Cartridges | The same four features plus host clock and timer |

The local firmware monitor sends virtual input over UART. Its flash and the browser's storage are separate. Wi-Fi, Bluetooth, GNSS, LoRa, IMU and the battery gauge have no active drivers here. None of the emulators measures physical sensor values.

## What an app sees

A [v1 manifest](../apps/rust.json) declares `requires` and `optional`. Missing requirements block activation. Missing optional features let the app continue with a fallback. The firmware checks again before running a module, independently of the monitor. Previous working releases and their data survive a rejected update.

A v1 guest can import `tasc.feature(i32) -> i32`. Pass a **single bit mask** such as `1 << 8` for GNSS. The result is 1 only for a declared and currently enabled feature. Zero, multiple bits, undeclared features and unavailable services return 0. A positive result grants neither access to the shared note nor a sensor reading. The only implemented package ABI is still Notes.

In the serial console, try `features`, `feature display` and `feature gnss`. The current QEMU adapter reports `enabled` for display and `unavailable` for GNSS. Unknown names return `unsupported`.

## Extending the driver

Keep the bit positions in [device.ts](device.ts) stable and append new names only. Choose a board ID, model, revision, display and supported subset. Supply a readiness mask from the adapter after initializing each service. Keep board checks out of app code. The current renderer targets a 240 × 320 monochrome panel. A different panel needs compatible layout, input and rendering work before it can be selected.

From the Core repository, regenerate and verify the C header and run the cross-language checks.

```sh
node firmware/drivers/build.ts --update
node firmware/drivers/build.ts
node --test
sh firmware/test/run.sh
pnpm --dir ../workspace firmware:test
```

The last command uses Docker and disposable QEMU flash for both cores. See [the package contract](../apps/) for packing and inspection.
