# Panel output

[The native adapter](panel.c) accepts the logical one-bit image from [Tasc UI](ui.c). The browser runs the same code in [a separate WebAssembly instance](../../simulator/wasm/panel.ts). The active T-Deck Pro path uses 240 × 320 pixels, a square pitch of 196 μm with a retained 9,600-byte browser output frame. The firmware UART path packs one 30-byte row at a time and sends full frames. The adapter reports about 130 ppi. Screen zoom and physical calibration in the browser are separate.

## Connecting a driver

Initialize a [Panel](panel.h) with the output geometry, pitch, colors and a retained buffer. Keep the buffer separate from the source and alive across calls. Native code allocates no heap memory. The required output size is `height * ((width * bits + 7) / 8)` bytes using integer division. For a streaming client see [screen.c](screen.c).

Call `panel_present` with the source length and logical dimensions. Each row starts on a byte boundary. Bit 7 is the leftmost source pixel. Rotation is clockwise in degrees. The nearest-neighbor fit centers the image and fills any margins with the paper color. Use `panel_point` to map a touch into logical pixels after rendering. Ignore taps in the margins.

| Result | Driver action |
| --- | --- |
| `PANEL_SKIP` | Leave the panel untouched. A serial client can still read the retained frame. |
| `PANEL_FULL` | Transfer all rows and reset the partial-update count. |
| `PANEL_REGION` | Transfer the changed rectangle in output coordinates. Apply controller-specific byte alignment when needed. |
| `PANEL_ERROR` | Reject the frame. The prior output remains intact. |

Set `budget` to the number of consecutive region updates supported before a full refresh. Zero selects full transfers for every change. An unchanged frame spends no budget. Force a full transfer after waking, changing the palette or failing a transfer. The controller must finish reading the buffer before the next presentation.

The two palette entries can target packed 1-, 2-, 4- or 8-bit values or RGB565 in high-byte-first order. The source still contains only ink and paper. Tests exercise alternate formats, rotation and a synthetic partial-update budget. Physical waveforms, timing, ghosting and display controller support remain unverified. Keep these capabilities disabled until the device driver can provide them.

## Verification

Run `node --test simulator/wasm/panel.test.ts` from Core. In the pinned firmware image, `sh test/panel-wasm.sh` rebuilds and compares the module. For an intentional change, run this from Workspace and review the generated binary alongside its source.

```sh
docker compose run --rm --no-deps -T \
  -v "$PWD/../core/simulator/wasm:/simulator/wasm" firmware sh test/panel-wasm.sh --update
```
