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

The [SVG control sheets](components.ts) illustrate a subset of the components. Use the simulator to check the actual panel layout and the guide to exercise the web controls.
