# Core development

Early development — establishing the foundations.

The implemented host tool checks a decoded JSON manifest and prints its application IDs in order. The [cartridge format](https://github.com/tasc-run/specs/blob/main/rfcs/0001-cartridge-manifest.md) is experimental. No code is installed, fetched or executed from a manifest.

## Try it locally

Use Node.js 22 or newer. From this checkout run `node --test` for the standalone tests. No package installation is required.

With sibling checkouts of [Specs](https://github.com/tasc-run/specs) and [Registry](https://github.com/tasc-run/registry), run the following commands.

```sh
node src/inspect.mjs --vectors ../specs/cartridges/vectors.json
node src/inspect.mjs ../registry/cartridges/field-notes.json
```

The second command prints `field-notes: notes, clock`. A malformed file or validation failure returns a nonzero exit code. This tool reads the entire file into memory. Use small local test files only.

## Device work

Firmware, native services, WebAssembly execution, the TSX compiler, UI and SDK are planned. Before claiming support for the LILYGO T-Deck Pro, record the board revision and toolchain, verify boot, display and keyboard on the device, and measure memory and power use. Passing the host tests does not establish hardware support.
