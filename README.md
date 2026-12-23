<img align="right" width="76" height="76" alt="" src="https://raw.githubusercontent.com/tasc-run/workspace/main/design-system/identity/core.svg">

# Tasc / Core

Operating system, WebAssembly runtime, TSX compiler, UI and SDK for Tasc. Start with the host-side cartridge inspector and UI preview.

[Documentation](docs/index.md) · [Roadmap](https://github.com/orgs/tasc-run/projects/1) · [Discussions](https://github.com/tasc-run/.github/discussions) · [Contributing](https://github.com/tasc-run/.github/blob/main/CONTRIBUTING.md)

## Project status

**Early development — establishing the foundations.**

The experimental host tools validate cartridge manifests and render an SVG application list with System, Light and Dark preferences. The [shared control previews](docs/index.md#shared-controls) illustrate focus and selection on the host. The OS, compiler, runtime, compiled UI framework and SDK are planned. Device support requires hardware validation.

## Development

Use Node.js 22 or later. Clone [Registry](https://github.com/tasc-run/registry) alongside Core for the example.

```sh
node --test
node src/inspect.mjs ../registry/cartridges/field-notes.json
node src/preview.mjs ../registry/cartridges/field-notes.json system dark > preview.svg
```

See the [development guide](docs/index.md) for examples and limitations.

## Across Tasc

[Specs](https://github.com/tasc-run/specs) · [Registry](https://github.com/tasc-run/registry) · [Link](https://github.com/tasc-run/link) · [Gateway](https://github.com/tasc-run/gateway) · [Workspace](https://github.com/tasc-run/workspace) · [Web](https://github.com/tasc-run/web) · [Community](https://github.com/tasc-run/.github)

[Security reporting](https://github.com/tasc-run/.github/blob/main/SECURITY.md) · [Governance](https://github.com/tasc-run/.github/blob/main/GOVERNANCE.md) · [RFCs](https://github.com/tasc-run/specs/tree/main/rfcs)

## License

No license has been selected for this repository yet. No separate permission for data or artwork is implied. Third-party tools retain their own licenses.
