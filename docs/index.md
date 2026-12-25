# Core development

Early development — establishing the foundations.

[Try Secure Storage](secure-storage.md) with separate device and cartridge recovery codes. Existing profiles remain unencrypted.

The implemented host tool checks a decoded JSON manifest and prints its application IDs in order. The [cartridge format](https://github.com/tasc-run/specs/blob/main/rfcs/0001-cartridge-manifest.md) is experimental. No code is installed, fetched or executed from a manifest.

## Try it locally

Use Node.js 22.23.4 or newer. From this checkout run `node --test` for the standalone tests. No package installation is required.

With sibling checkouts of [Specs](https://github.com/tasc-run/specs) and [Registry](https://github.com/tasc-run/registry), run the following commands.

```sh
node src/inspect.mjs --vectors ../specs/cartridges/vectors.json
node src/inspect.mjs ../registry/cartridges/field-notes.json
```

The second command prints `field-notes: notes, clock`. A malformed file or validation failure returns a nonzero exit code. This tool reads the entire file into memory. Use small local test files only.

## Preview the cartridge UI

The experimental host renderer turns a valid manifest into an ordered SVG list. These previews use the same Field Notes data.

| Light | Dark |
| --- | --- |
| ![Field Notes in light mode, with notes followed by clock](field-notes-light.svg) | ![Field Notes in dark mode, with notes followed by clock](field-notes-dark.svg) |

Run these commands from Core. The first two reproduce the checked-in examples. The last simulates a host reporting a dark appearance.

```sh
node src/preview.mjs ../registry/cartridges/field-notes.json light > light.svg
node src/preview.mjs ../registry/cartridges/field-notes.json dark > dark.svg
node src/preview.mjs ../registry/cartridges/field-notes.json system dark > system.svg
```

[Theme tokens](../src/themes.json) define the canvas, foreground and decorative accent. [resolveTheme(preference, system)](../src/theme.ts) returns the selected mode and colors. An embedding host supplies its current appearance and can render again when it changes.

- **System** (`system`, the default) follows the supplied appearance. Missing or unrecognized host information falls back to Light.
- **Light** (`light`) and **Dark** (`dark`) override the supplied appearance. Unknown preferences are rejected.
- The CLI accepts `light` or `dark` as its optional final argument. It does not read OS settings or persist a preference.

The [view](../src/cartridge-view.ts) uses the shared sans-serif font for IDs and a monospace status label. Rows use muted numbering and theme-specific dividers. Orange marks the header decoratively. The mode has a text label. Tests compare the SVG output to both examples and check the foreground against its canvas at the 4.5:1 AA threshold for normal text. Actual fonts depend on the viewer.

## Shared controls

| Light | Dark |
| --- | --- |
| ![Light theme with focused System selector, action button and selected Core row](components-light.svg) | ![Dark theme with focused System selector, action button and selected Core row](components-dark.svg) |

The [component metrics](../src/ui/components.json) and theme colors drive a [320-pixel host preview](../src/ui/components.ts). Both examples show System with a supplied host appearance. The outline shows keyboard focus and the check identifies the selected row. The cartridge list shares the 64-pixel rows and status marker.

```sh
node src/ui/sheet.mjs light > docs/components-light.svg
node src/ui/sheet.mjs dark > docs/components-dark.svg
```

These standalone SVGs can be copied into a static site. They illustrate states without handling input. The host supplies fonts. These examples predate the native Notes renderer. The full component library, device focus model and physical validation remain open.

The [native widget API](../firmware/main/ui.md) and the [Astro components](https://github.com/tasc-run/web/tree/main/src/components) use these metrics through generated C and CSS. Edit the JSON here and run `pnpm ui:sync` in Workspace. Then rebuild the UI Wasm module if its output changes. Try the controls in the [Notes preview](https://docs.tasc.run/#note-preview). The browser uses semantic HTML for text entry, dialogs and keyboard focus. Firmware draws controls into a bitmap. The guest compiler currently supports only a fixed button grid with two text fields.

## Build an event app

Try [Calculator](https://ui.tasc.run/) in the component catalog, then [open the same app in System Core](https://sim.tasc.run/core/?app=calculator). Compare the Rust and Go guests independently of the selected Core. Enter `6*7=` and check for `42`. The [example](../examples/calculator/) shares one [restricted TSX layout](../examples/calculator/ui.tsx) across both releases.

[Calendar](calendar.md) uses shared date, time and reminder services. [Open Calendar](https://sim.tasc.run/core/?app=calendar), use **Settings → Date & time** to select manual or simulated GPS time, and try a reminder on Home. The local QEMU test compares both firmware builds with the browser renderer.

[Open Contacts](https://sim.tasc.run/core/?app=contacts) to create, search, edit and delete up to 64 synthetic records. [The example](../examples/contacts/) includes both packages, keyboard shortcuts and a cross-Core persistence test.

[Ledger](../examples/ledger/) shares a TSX grid between its Rust and Go releases. [Open the simulator](https://sim.tasc.run/core/?app=ledger), press **8**, **Set**, **+1**, then **1st**. Reload and select **8** to recover the edited balance. See [paged SQLite storage](sqlite.md#paged-access-with-ledger) for the corresponding firmware test and the separate [2,048-entry capacity check](../examples/ledger/capacity/).

Calculator, Ledger and Contacts use the TUI1 grid. Notes uses its document interface and Timer uses the countdown view. Calculator uses the [typed SQLite queries](../sdk/#versioned-tables-and-typed-queries) to browse the ten latest operations. Its [private firmware database](sqlite.md) also contains a second table for the completion counter. System Core saves history locally when browser storage is available. The [firmware monitor](../firmware/#calculator) requires **Enable saving** after each install or update. Try recalling a saved result after restarting. The separate 32-byte clipboard buffer is volatile.

From the Core root, follow the [SDK prerequisites](../sdk/) and run these commands. Use `--language go` for TinyGo.

```sh
export PATH="$PWD/sdk:$PATH"
tasc create my-counter --language rust
cd my-counter
tasc build
tasc dev
```

The development server reloads your local browser preview on edits. With the [QEMU monitor](../firmware/#calculator) running, use `tasc install build/my-counter.tasc` from the app directory. Increase the revision to update the same ID. Only the guest needs rebuilding after the generic widget runtime is present.

## Browser and device

The [driver](../firmware/drivers/) describes the board. Rust and TinyGo combine its capabilities with runtime readiness and policy. Open **Device & display** to check availability. A [package](../firmware/apps/) can require a feature or query an optional one during execution. App permissions remain separate.

Home, Status, About, Notes, Settings, Date & time, Calendar, Device, Power, Sleep, Timer, Calculator, Ledger and Contacts use native Tasc UI. The menu, field values, actions, headers and status lines share one system text setting. [The renderer](../firmware/main/ui.c) draws a 240 × 320 one-bit frame on both firmware targets and as a separate freestanding WebAssembly module in the browser. TypeScript maps pointer coordinates and UTF-16 selections to the same [layout](../simulator/caret.ts) and UTF-8 boundaries. See [Tasc Terminal](../firmware/fonts/) for type sizes and calibration.

The [Core simulator](https://sim.tasc.run/core/) runs the [Rust and TinyGo sources compiled to WebAssembly](../simulator/wasm/). On either engine, open **Home → Settings** to change text size and theme. Open **Device** in Settings for feature states or **Power** to change sensor policy. The [panel adapter](../firmware/main/panel.md) converts the logical frame for a display driver. Open Status to check the Core identity. Save a note, switch engines, then reopen Notes. Browser storage and the QEMU flash are separate.

The TypeScript [browser simulator](../simulator/) runs independent host-side app prototypes. The [ESP32-S3 firmware](../firmware/) boots a Rust or TinyGo Core with common C drivers. The [QEMU monitor](../tools/emulator/) reads the one-bit framebuffer and can restart the virtual device with the other Core. Switch between the two [bundled WebAssembly implementations of Notes](../firmware/#webassembly-apps) without rebooting. See [the shared interface](../firmware/main/core.h) and [compatibility checks](../experiments/).

Open **Home → Timer** to run the [event SDK example](../experiments/timer-wasm/). Enable auto-save, select a preset, start and pause the countdown. In **Hardware lab**, choose the Go release. The remaining time survives the switch and write access starts disabled for the new release. Turn off the timer service to test how Core handles missing requirements. The [driver guide](../firmware/drivers/) covers panel modes and virtual sensor states.

To try a live update, follow the [App Manager walkthrough](../firmware/#app-manager). It replaces a Rust guest with a Go guest under the same ID while keeping the firmware and saved note.

No physical T-Deck Pro has been tested. Use the [first-board protocol](hardware/t-deck-pro.md) and [blank run record](hardware/run-template.md) to document the original firmware before any flash and test future Tasc builds separately.
