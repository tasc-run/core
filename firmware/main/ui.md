# Native Tasc UI

The browser and firmware use the same [C renderer](ui.c). Its [widget API](ui_widgets.h) draws into a 240 × 320 logical frame. Each row has 30 bytes with the leftmost pixel in the most significant bit. The display adapter handles delivery and palette. The UI does not allocate memory, read hardware or take ownership of strings.

The [system TSX templates](../../src/ui/) describe the screens rendered by the host, including the Notes editor, Timer countdown and Organizer sheets. App packages provide data and actions through their interfaces. The [guest button grid](#guest-button-grids) is a separate, restricted TSX format. Only trusted firmware code calls the widget API directly.

## Share controls with the website

[Core](../../src/ui/components.json) owns the component metrics. Workspace generates [ui_contract.h](ui_contract.h) and [components.css](https://github.com/tasc-run/web/blob/main/public/components.css) together. Run `pnpm ui:sync` after editing the contract and `pnpm check` to catch drift. The [Notes preview](https://docs.tasc.run/#note-preview) uses HTML controls and the TrueType build of Tasc Terminal. Native screens use the bitmap build. The two targets share spacing, strokes and progress height. Native sizes follow the device type scale.

## Compose a screen

Compose [system screens](../../src/ui/screens.tsx) with Tasc UI. The compiler reserves a cell for each child, including hidden actions. For example, these two buttons share one row and a focus state.

```tsx
export const Choice = (accepted: boolean) => (
  <Screen>
    <Dialog box="12 100 216 110" title="Apply?" message="Choose an action" />
    <Grid box="12 258 216 52" columns={2} gap={8}>
      <Button label="Cancel" primary={!accepted} />
      <Button label="Apply" primary={accepted} />
    </Grid>
  </Screen>
);
```

The [generation guide](../../src/ui/#regenerate-and-verify) covers the native header and browser build. A native adapter calls `ui_begin(size)` once per frame to clear the framebuffer and select a [Tasc Terminal layout](../fonts/) for 12, 14, 15 or 17 px, with 15 px as the fallback. Overlays reuse the current frame. The adapter passes values into the generated view. Keep input strings valid UTF-8 and labels short enough for the largest body size. Single-line text that cannot fit is omitted.

| Component | Entry point | Example |
| --- | --- | --- |
| Text | `ui_text` | Align device properties and values on opposite edges. |
| Button | `ui_button` | Use a primary action and a secondary action in Notes, Timer and Device. |
| Input | `ui_input_field` | Draw a multiline field with wrapping, scrolling, selection and a caret. Supply validated UTF-8 with byte offsets on scalar boundaries, at most 512 bytes. Returns the byte count. |
| List | `ui_list` | Draw Home with an inverted focus row. |
| Select | `ui_select` | Choose text size or theme with previous and next chevrons. |
| Toggle | `ui_toggle` | Display the binary preference and its current label in Power. |
| Dialog | `ui_dialog` | Draw the sleep notice and wake instructions. The caller handles dismissal. |
| Icon | `ui_icon` | Draw a previous or next chevron at the current optical size. |
| Progress | `ui_progress` | Draw countdown progress or a battery level against a maximum of 1–65,535. |
| Stack | `ui_stack` | Lay out equal rows with integer gutters and zero-based indices. |
| Grid | `ui_grid` | Divide the available area into rows and columns in row-major order. |

## Focus, touch and device state

Core owns selection and transitions. Use [the shared touch geometry](../../simulator/caret.ts) to map pointer events. Settings has six rows for text size, theme, device capabilities, power, date and time, and preferences. The first two step either way. Power reserves one row for battery status. Its three controls map to the remaining rows. Focus uses inverse ink, so it remains visible without color. Back and Home stay in the header.

- `ui_sheet` draws the Organizer launcher, consent, preferences, notification inbox and app views. A sheet has one title, eight content lines and three action labels. `ui_language` sets the language for supported system labels. The active [Organizer package](../../docs/calendar.md) supplies its own translated strings. The previous `ui_calendar` renderer remains available to the legacy path.
- `ui_clock` draws the local clock, time source and offset in Date & time. A pending notification uses `ui_reminder` for the Home banner or `ui_pending` for a small bell while editing.
- `ui_device` displays Display, Input, Services, Sensors and Radios. Each feature is **Unsupported** if absent from the profile, **Not ready** if its adapter is unavailable, **Blocked** if policy disables it, and **Ready** otherwise. Prev and Next start at the layout’s action baseline and split at x = 120. An enabled input is still virtual on the simulator and QEMU.
- `ui_power` accepts a percentage or an unknown value outside 0–100. Unknown battery state has no progress bar. The controls show manual preferences. The footer shows effective sensor policy and automatic saving. The [Core flags](core.h) carry policy and charging status. Bit 6 signals an unconfirmed preference write.
- `ui_sleep` draws a static wake prompt. The frame alone provides no proof of electrical sleep on a real device.

## Guest button grids

The [SDK](../../sdk/) compiles a fixed TSX tree into a [144-byte layout](widget_page.h) in guest WebAssembly memory. A Stack holds a caption and value followed by a Grid of up to 20 Buttons. The host checks and copies the layout and strings on every event. It owns the font, focus, button bounds and rasterization. Guests supply labels and actions without receiving framebuffer access. See the [TUI1 byte layout](https://github.com/tasc-run/specs/blob/main/decisions/0006-event-apps.md#button-grid-view).

Use the [Calculator source](../../examples/calculator/ui.tsx) to compare the [catalog](https://ui.tasc.run/), [System Core](https://sim.tasc.run/core/?app=calculator) and [local QEMU monitor](../README.md#calculator). Calculator uses TUI1. Notes and Timer still use dedicated views. The [optional data and clipboard buffers](../../sdk/#private-data-and-clipboard) keep 512 bytes of private state and 32 bytes of transient text separate from the layout. Only this fixed tree compiles today. The full Astro and native control sets are not exposed to guests.

## Verification

Run `node firmware/fonts/build.ts` and `node --test simulator/wasm/ui.test.ts` from Core. Rebuild the browser renderer from Workspace using `docker compose run --rm --no-deps -T -v "$PWD/../core/simulator/wasm:/simulator/wasm" firmware sh test/ui-wasm.sh --update`. Omit `--update` to compare a clean build with the checked-in bytes. Run `pnpm firmware:test` from Workspace to compare the browser and firmware frames using disposable flash.
