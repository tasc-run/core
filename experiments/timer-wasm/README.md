# Timer · event SDK experiment

Timer is an installable countdown written twice against the same interface. The [Rust release](../../firmware/apps/timer.tasc) is revision 1. The [Go release](../../firmware/apps/timer-go.tasc) is revision 2 under the same ID, `timer`. Both require display, storage and a timer service. Keyboard and touch are optional. The guest language is independent of the selected Core.

## Try the releases

From Core, inspect the packages and run the shared tests without compiling the guests.

```sh
node firmware/apps/pack.mjs inspect firmware/apps/timer.tasc
node firmware/apps/pack.mjs inspect firmware/apps/timer-go.tasc
node --test test/timer-package.test.ts
```

Install revision 1 using the local [App Manager](../../firmware/#app-manager). Grant write access for this app to save progress. Choose one minute, start the countdown and pause it. Update to revision 2 and check the remaining time. An update resets write access. Grant it again to keep further changes. Only install releases you trust.

## Guest interface

The [Rust SDK](sdk/events.rs) exposes event and field identifiers and an `export_app!` macro. See [timer.rs](timer.rs) for a complete application. The [Go SDK](sdk/events.go) supplies the same identifiers. The [Go application](timer.go) uses TinyGo's `//go:wasmexport` directives for the two entry points.

Version 1 uses the existing 56-byte package header. Byte 5 selects the ABI. Value 1 retains `tasc.notes.v0` and value 2 selects `tasc.events.v1`. The latter requires a v1 manifest. It uses permission bits 0 and 1 for `data.read` and `data.write`. Read access is mandatory. The host scopes each state word to the installed app and controls persistence. These guests have no Notes imports or direct filesystem access. The only allowed function import is the optional `tasc.feature` query.

The host passes a 32-bit state word into `tasc_event(event, value, state) -> state`. Zero means no previous state. All arguments and return values use Wasm i32. The guest interprets the argument bits as unsigned. Every call must finish promptly. The host supplies elapsed seconds so an app never waits inside the interpreter.

| Event | Code | Timer behavior |
| --- | ---: | --- |
| Restore | 0 | Normalize saved data and pause. Use 25 minutes for missing or invalid data. |
| Toggle | 1 | Start or pause. At zero, restart the selected duration. |
| Reset | 2 | Pause and restore the selected duration. |
| Previous or next | 3, 4 | While stopped, cycle through 1, 5, 15, 25 and 45 minutes. |
| Elapsed | 5 | Subtract `value` seconds while running. Stop at zero. |
| Suspend | 6 | Pause and keep the remaining time. |

The initial view supports a countdown. The host calls `tasc_view(state, field) -> value` for remaining seconds (0), duration in seconds (1) and running flag (2). The native renderer owns fonts, layout, theme and controls. Duration is 1–3,600 seconds. Remaining time cannot exceed duration. Running is 0 or 1. Both example guests export one 64 KiB memory page. If present, call `_initialize` once before the first event.

Timer encodes remaining seconds in bits 0–15, a one-based preset index in bits 16–23 and the running flag in bit 24. Higher bits are reserved. Both languages preserve this representation so a saved word survives an update. Other apps may choose their own representation.

## Build and verify

The checked-in releases used Rust 1.99.1 with the `wasm32-unknown-unknown` target, Go 1.27.5, TinyGo 0.45.0 and Binaryen 134.a on macOS arm64. Use the same tool versions for byte comparison. Put `rustc`, `go`, `tinygo` and `wasm-opt` on PATH. An isolated toolchain can set `RUST_SYSROOT`, `RUST_LLD` and `WASMOPT`.

```sh
node experiments/timer-wasm/build.ts
```

The build compiles both programs under the ignored `build/` directory, runs [shared transitions and cross-language restore checks](verify.ts), and compares source digests and complete packages. To publish an intentional change, adjust the revision, run `node experiments/timer-wasm/build.ts --update` and review the resulting source, digest and package changes together. A digest checks integrity. It cannot authenticate the publisher.

To experiment with a distinct ID, copy [timer.json](../../firmware/apps/timer.json) to a local manifest, choose a new ID and pack the rebuilt module to a new path.

```sh
node firmware/apps/pack.mjs pack my-timer.json experiments/timer-wasm/build/timer.wasm my-timer.tasc
```
