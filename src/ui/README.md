# Tasc UI

[components.json](components.json) defines the shared control geometry and theme states. [themes.json](../themes.json) supplies the palette. With Core, Web and Workspace checked out side by side, run `pnpm --dir workspace ui:sync` from their parent directory after editing the contract. Run `node workspace/tools/ui.mjs --check` to detect stale outputs without rewriting them.

The generator writes Web’s `public/components.css` and the firmware’s `main/ui_contract.h` under `firmware/`. Both are checked in so either project can build independently. The [firmware API](../../firmware/main/ui_widgets.h) draws into a monochrome framebuffer. [Web](https://github.com/tasc-run/web/tree/main/src/components) uses semantic HTML with browser focus, keyboard and touch support. The website keeps its editorial typeface and uses Tasc Terminal for the editable [Notes example](https://docs.tasc.run/#note-preview). Browser text shaping can differ from the physical panel.

| Firmware | Astro | Example |
| --- | --- | --- |
| `ui_text` | Text | Status and storage labels |
| `ui_button` | Button | Page actions, preview reset |
| `ui_input_field` | InputField | Multiline note |
| `ui_list` | List | Repositories and guide contents |
| `ui_select` | Select | Theme and text size |
| `ui_toggle` | Toggle | Preview inversion |
| `ui_dialog` | Dialog | Storage explanation |
| `ui_icon` | Arrow | Directional SVG links |
| `ui_progress` | Progress | UTF-8 bytes used |
| `ui_stack` | Stack | Preview and dialog layout |
| `ui_grid` | Grid | Responsive controls and actions |

## Writing a system screen

Edit [screens.tsx](screens.tsx). Each exported view takes the values for one frame and returns a `Screen`. For example, Sleep receives the bounds of its dialog from the native adapter.

```tsx
export const Sleep = (prompt: Rect) => (
  <Screen>
    <Dialog box={prompt} title="Asleep" message="Tap or press a key" />
  </Screen>
);
```

The [static compiler](screens.ts) turns component trees into calls to [native Tasc UI](../../firmware/main/ui.c) in [ui_screens.h](../../firmware/main/ui_screens.h). Use literal strings, numbers, booleans or named parameters. A `when` binding controls visibility. A hidden child keeps its position in a Stack or Grid so touch targets stay aligned. A `Space` reserves an empty cell. The compiler rejects unknown tags, extra properties and executable expressions.

- Use `Toolbar`, `Footer`, `LinkRow`, `InputRow` and `Stepper` to compose settings and navigation. `Battery` and `FeatureList` display device state.
- Notes uses `Input` and `StatusBar`. Timer uses `Countdown`, `Progress` and `Preset`. Both use the same primary and secondary button slots.
- Calendar, Clock, Tasks, preferences and permission prompts share the Organizer template. `SheetTitle`, `SheetRows` and three `SheetKey` cells display the host or app values. `Bell` and `Banner` overlay an existing frame.
- For app grids, `Readout` and `Keypad` render the validated guest layout. App actions and state remain in the guest. The renderer owns the pixels, type size and focus.

The separate [Cartridges demo](../../simulator/cartridges.tsx) compiles its display to semantic HTML with the [same parser](parse.ts). The keyboard and lab controls belong to the simulator. The public website uses Astro.

## Regenerate and verify

From Core, regenerate the native header and the HTML demo, then check the source contracts.

```sh
node src/ui/screens.ts
node simulator/cartridges.ts
node --test test/screens.test.ts simulator/cartridges.test.ts
```

With sibling checkouts, `pnpm ui:sync` in Workspace also generates both views. Rebuild [ui.wasm](../../simulator/wasm/ui.wasm) using the [pinned firmware image](../../firmware/main/ui.md#verification) when the native output changes. Run `node --test simulator/wasm/screens.test.ts simulator/wasm/ui.test.ts` in Core. The pixel fixtures cover four text sizes. Review visual changes at each size before updating a fixture.

From Workspace run `pnpm firmware:ui` for QEMU parity, then `pnpm public:sync` and `pnpm check` to verify the static snapshots and versioned URLs. The checked-in files keep Core and Web independently buildable.

## What an app can declare

The [SDK](../../sdk/) accepts a fixed TSX tree with a Stack, two bound Text fields and a Grid of up to 20 Buttons. The host handles focus, hit testing and rendering. The eleven controls above belong to the system and website. General composition in guest apps remains [planned](https://github.com/tasc-run/specs/blob/main/docs/roadmap.md).

Compare [Calculator’s source](../../examples/calculator/ui.tsx) with the [HTML and native views](https://ui.tasc.run/) of the same guest. Open [System Core](https://sim.tasc.run/core/?app=calculator) to try the device controls. The [SVG control sheets](components.ts) illustrate static states.
