# Trail

[Install Rust v1](dist/trail.tasc) or [update to Go v2](dist/trail-go.tasc). Both use app ID `trail` and the same [native TSX layout](ui.tsx).

## Read a position

For a T-Deck Pro bench session, check the [onboard receiver](../../firmware/drivers/gnss/) first. The [companion console](../../tools/board/mesh/) supports `--onboard-gps` or a separate wired receiver. Hardware validation is open.

Trail starts on latitude. Choose **Lat** (L) or **Lon** (O) to read the selected coordinate. Choose **GPS** (R) to refresh it. The caption identifies a simulated fix or receiver data. Coordinates use signed decimal degrees with six fractional digits. Negative values mean south or west. The number of digits describes the data format and gives no guarantee of GPS accuracy.

The screen shows the last requested reading. Each action requests a fresh status from Core. A missing, blocked, stale, out-of-range or unknown fix clears the coordinate on that action. Wait for a valid fix and refresh. Trail supports devices without GNSS and requires no location history, clipboard, private storage or radio transmission. It has no background tracker. Physical receiver validation remains open.

## Device contract

The only guest import is `tasc.device(1, field, 0)`. Field 0 reports off, searching, valid, stale or blocked. For a valid fix, field 3 reports the source (1 simulated, 2 receiver) and fields 1 and 2 give latitude and longitude in signed microdegrees. The app checks both ranges and rechecks status before displaying the requested axis.

## Build and verify

From the Core root with the [SDK](../../sdk/) toolchain installed, run

```sh
sdk/tasc build examples/trail --output examples/trail/build/trail.tasc
sdk/tasc build examples/trail --language go --revision 2 --output examples/trail/build/trail-go.tasc
cmp examples/trail/build/trail.tasc examples/trail/dist/trail.tasc
cmp examples/trail/build/trail-go.tasc examples/trail/dist/trail-go.tasc
node --test examples/trail/trail.test.ts
```

The tests instantiate both Wasm modules with controlled device responses, including zero, signed limits, missing coordinates and stale fixes. Matching toolchain versions are needed for binary comparison.
