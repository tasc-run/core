# Units

[Install Rust v1](dist/units.tasc) or [update to Go v2](dist/units-go.tasc). Both packages share the [native TSX layout](ui.tsx) and app ID `units`. Either version can run independently.

## Convert offline

Type a number or use the keypad. The upper line shows the input and direction. The result changes with every digit. For example, `10` shows `10 km > mi` and `6.214 mi`.

| Key | Pair | Definition |
| --- | --- | --- |
| K | km / mi | 1 international mile = 1.609344 km |
| W | kg / lb | 1 pound = 0.45359237 kg |
| T | C / F | Fahrenheit = Celsius × 9/5 + 32 |
| L | L / gal | 1 US liquid gallon = 3.785411784 L |
| M | m / ft | 1 international foot = 0.3048 m |

Choose a pair for the forward conversion. **S** reverses the direction and keeps the input. **C** clears the number, **B** deletes one character, **~** toggles the sign and **.** starts the fractional part. Try `C32TS` for freezing point in Celsius or `C40~T` for −40 °F.

Enter up to six whole and three fractional digits. The app uses integer ratios and rounds once to the nearest thousandth, with ties away from zero. Copy transfers the numeric result alone. Paste replaces the input with a signed or unsigned number using a dot or comma. A result over six whole digits can be copied to another app but exceeds this input limit. Invalid input hides the result and disables copying until the next valid edit. The last accepted input stays visible.

Units only asks for read access. It keeps no database, saved history or network connection. Clipboard actions explicitly exchange text with the host.

## Build and verify

From the Core root with the [SDK](../../sdk/) toolchain installed, run

```sh
sdk/tasc build examples/units --output examples/units/build/units.tasc
sdk/tasc build examples/units --language go --revision 2 --output examples/units/build/units-go.tasc
cmp examples/units/build/units.tasc examples/units/dist/units.tasc
cmp examples/units/build/units-go.tasc examples/units/dist/units-go.tasc
node --test examples/units/units.test.ts
```

The tests run both releases in the simulator's widget host and compare all ten conversion directions against a BigInt reference. Binary comparison requires matching toolchain versions.
