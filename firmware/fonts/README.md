# Tasc Terminal

Tasc Terminal is the monospace face for [Tasc UI](https://sim.tasc.run/core/). Home, Status, About, Notes, Settings and Timer share a single type scale. The firmware draws it directly into a 9,600-byte, one-bit framebuffer. The Core simulator runs the same drawing code compiled to WebAssembly. Both use the same [layout metrics](../../simulator/caret.ts). The [TrueType file](../../simulator/TascTerminal-Regular.ttf) exposes the master drawings for design work. Desktop rasterizers can produce different pixels.

## Reading sizes

Open **Home → Settings → Text size**. The selected size takes effect immediately on every page. **Theme** changes the palette without changing the layout. Firmware saves both choices in NVS and the browser saves them locally. Each keeps the choices across Core switches. The [cartridge prototype](https://sim.tasc.run/) uses the same setting, the TrueType face and HTML controls. Its Settings screen also has a Text selector.

On Home the six [launcher rows](../../simulator/caret.ts) are 41, 40, 38 or 37 panel pixels tall at 12, 14, 15 or 17 px respectively. Larger headers leave less room for rows on the 320-pixel panel. Menus and detail values use the body size, with a larger centered title, smaller field names and a status line. The foreground and background swap on the selected row. Back restores that selection.

The table describes Notes. The first number is the nominal body size in panel pixels. Save and Clear use the same size as the note. Back and Home scale with the toolbar. Their touch targets and those of the two buttons stay at least 44 panel pixels high. Changing size leaves the stored text alone.

| Body and buttons | Title | Status | Cell width × line pitch | Columns × lines | Header height | Button height |
| --- | --- | --- | --- | --- | --- | --- |
| 12 | 14 | 12 | 8 × 18 | 27 × 11 | 36 | 34 |
| 14 | 15 | 12 | 9 × 21 | 24 × 9 | 40 | 38 |
| 15 (default) | 17 | 14 | 10 × 22 | 21 × 8 | 44 | 42 |
| 17 | 21 | 15 | 12 × 25 | 18 × 7 | 48 | 46 |

Capacity assumes uninterrupted text. Word wrapping can leave space at the end of a line. Smaller sizes use [optical adjustments](optical.ts) to keep counters open on a binary display. At 14 and 15 the capitals are both 11 pixels high. The 15 px version uses wider, heavier strokes.

The [LILYGO reference](https://wiki.lilygo.cc/products/t-deck-series/t-deck-pro/) has a 3.1-inch e-paper panel. Its [driver](https://github.com/Xinyuan-LilyGO/T-Deck-Pro/blob/02b3e82a64926a1d9f907f3b5538a40d1e48795c/lib/GxEPD2/src/gdeq/GxEPD2_310_GDEQ031T10.h#L23-L35) uses 240 × 320 pixels. The [GDEQ031T10 panel drawing](https://www.laskakit.cz/user/related_files/gdeq031t10.pdf#page=5) gives a 47.04 × 62.72 mm active area, or 0.196 mm per pixel (about 130 ppi). At 15 px the lowercase x is 9 pixels tall, about 1.76 mm. Use **Display → Calibrate** with a ruler to judge physical size. Screen zoom changes the result.

Mixed case, distinct forms for 1/I/l and 0/O, adjustable size and generous line spacing are design choices for readability. Try 17 px for larger text. The face still needs reading tests with people with dyslexia and on the physical panel. Check accented letters, selection, the last line, contrast and partial refresh in both themes.

The [website preview](https://docs.tasc.run/#note-preview) uses the TrueType build at the same four nominal sizes. [Native controls](../main/ui.md) use the bitmap build, including the Device inspector, Power controls and sleep dialog.

## Reproduce the assets

Run from the Core root with the sibling Workspace and its firmware image available.

```sh
node firmware/fonts/build.ts --update
cd ../workspace
docker compose run --rm --no-deps -T -v "$PWD/../core/simulator/wasm:/simulator/wasm" firmware sh test/ui-wasm.sh --update
pnpm firmware:ui
pnpm public:sync
```

Run `node firmware/fonts/build.ts` without arguments in Core to check the generated files. The [master](terminal.ts) covers 162 characters, including precomposed Italian accents. The renderer shows □ for missing characters and keeps their UTF-8 bytes intact. Each scalar occupies a cell. Complex shaping and combining sequences still need work.

The original drawings and generated font assets are reserved under the [Tasc brand policy](https://github.com/tasc-run/.github/blob/main/BRAND.md). The build code and renderer are [MPL-2.0](../../LICENSE).
