<img align="right" width="76" height="76" alt="" src="https://raw.githubusercontent.com/tasc-run/workspace/main/design-system/identity/core.svg">

# Tasc / Core

Tasc operating system experiments. Boot the [ESP32-S3 firmware](firmware/) in QEMU or try the [interactive simulator](simulator/) in your browser.

[Project page](https://core.tasc.run/) · [Documentation](docs/index.md) · [Roadmap](https://github.com/orgs/tasc-run/projects/1) · [Discussions](https://github.com/tasc-run/.github/discussions) · [Contributing](https://github.com/tasc-run/.github/blob/main/CONTRIBUTING.md)

## Project status

**Early development — establishing the foundations.**

The [ESP32-S3 firmware](firmware/) boots a reference Rust Core or an experimental TinyGo Core. Both run the bundled [Rust and Go Notes apps](experiments/notes-wasm/) as WebAssembly inside QEMU. They use the same C drivers and preserve one note across app changes, restarts and Core changes. The separate TypeScript browser simulator offers Notes, Clock and Timer across two cartridges.

The [App Manager](firmware/#app-manager) installs, launches, updates and removes trusted local [`.tasc` packages](firmware/apps/) in QEMU without rebuilding either firmware. Notes apps share one note. [Timer](experiments/timer-wasm/) exercises a second interface for events, private state and a native countdown. Its Rust and Go releases run unchanged in the browser and in local QEMU. New installations and updates start read-only. The experimental [SDK](sdk/) compiles a restricted TSX grid for [Calculator](examples/calculator/). Notes and Timer use separate native views. Calculator uses [typed queries and versioned tables](sdk/#versioned-tables-and-typed-queries) in a [private SQLite database](docs/sqlite.md) on either firmware. It keeps its ten latest operations and a completion counter. The browser uses local storage. In QEMU, choose **Enable saving** after each install or update to persist new entries. Try [Calculator in the UI catalog](https://ui.tasc.run/) or [open it in System Core](https://sim.tasc.run/core/?app=calculator). No physical T-Deck Pro has been validated.

Open **Home → Organizer** to try [Calendar](https://sim.tasc.run/core/?app=calendar), [Clock](https://sim.tasc.run/core/?app=clock) and [Tasks](https://sim.tasc.run/core/?app=tasks). These installable WebAssembly packages share system scheduling and notifications. Use **Settings → Preferences** to manage language, formats, app permissions, priority, quiet mode and simulated wake. **Date & time** accepts a manual clock or simulated GPS with an [offline time-zone table](docs/time-zones.md).

The simulator starts with the three packages installed. In local QEMU, install them from **App Manager → Organizer** on compatible firmware. Try a repeating appointment, an alarm and a checklist. The 32 shared records survive app removal. See the [usage guide](docs/calendar.md) and [SQLite upgrade and recovery notes](docs/organizer-storage.md). Use sample data only.

[Contacts](examples/contacts/) stores up to 64 synthetic names and numbers. [Try search and editing](https://sim.tasc.run/core/?app=contacts) or update from Rust to Go in local QEMU and check that the directory survives a restart.

[Ledger](examples/ledger/) shows how to page through 256 sample entries with a 512-byte guest buffer. [Try it in System Core](https://sim.tasc.run/core/?app=ledger) or run the [SQLite persistence and memory checks](docs/sqlite.md#paged-access-with-ledger) in local QEMU. The [capacity test](examples/ledger/capacity/) uses the same buffer for 2,048 entries across 64 pages.

Try the [cartridge simulator](https://sim.tasc.run/) or run the [Rust and TinyGo system cores in WebAssembly](https://sim.tasc.run/core/) in your browser. See the [firmware lab](https://lab.tasc.run/) for local ESP32-S3 emulation.

The [device profile](firmware/drivers/) identifies the LILYGO T-Deck Pro. Open **Device & display** to see which features the current session provides. Both cores check app requirements before activation. The browser’s **Hardware lab** can simulate service failures and sensor states. Physical sensor and radio drivers still need hardware work.

[Tasc UI](firmware/fonts/) draws Home, Status, About, Notes, Settings, Date & time, Organizer, Timer and Calculator with one 240 × 320 monochrome renderer in the Core simulator and local QEMU. Open **Home → Settings** to choose 12, 14, 15 or 17 px for Tasc Terminal and a System, Light or Dark theme. Both settings survive restarts and Core switches. Open **Device** to check what an app can use and **Power** to control sensor access or try simulated sleep. The [native controls](firmware/main/ui.md) and [Astro components](https://github.com/tasc-run/web/tree/main/src/components) share a [design contract](src/ui/components.json). General TSX composition and physical e-paper tests remain open.

Use [Virtual cartridge](https://sim.tasc.run/core/#cartridge-lab) to take Calendar, Clock and Tasks from Device A to B. Select the app source and data separately. Installed Calculator can open its [private SQLite history on the cartridge](docs/virtual-cartridges.md#take-calculator-history-to-another-device). Select [Contacts](docs/virtual-cartridges.md#take-contacts-to-another-device) to carry up to 64 names and numbers in a separate SQLite file. Local installation remains available. [Try the round trip in the simulator and local QEMU](docs/virtual-cartridges.md).

## Development

With Docker Compose and the sibling [Workspace](https://github.com/tasc-run/workspace/blob/main/docs/index.md#run-tasc-locally), run `pnpm --dir ../workspace dev` for the [browser simulator](http://127.0.0.1:4177). Run `pnpm --dir ../workspace firmware:screen` for the [live QEMU screen](http://127.0.0.1:4178). Never flash the emulator image to a physical board.

Use Node.js 22.23.4 or newer. Clone [Registry](https://github.com/tasc-run/registry) alongside Core for the example.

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

Original Core source, tests, UI contracts, themes and code examples, including
snippets in documentation, are covered by the [Mozilla Public License 2.0](LICENSE)
(`MPL-2.0`). This Source Code Form is subject to the terms of the Mozilla Public
License, v. 2.0. If a copy of the MPL was not distributed with this file, you
can obtain one at https://mozilla.org/MPL/2.0/.

Original documentation and specifications are under [CC BY 4.0](LICENSES/CC-BY-4.0.txt).

The Tasc name, logos, illustrations and other visual assets are reserved under
the [brand policy](https://github.com/tasc-run/.github/blob/main/BRAND.md).
Third-party material, including fonts and dependencies, retains its own terms. [SQLite](https://sqlite.org/copyright.html) is in the public domain.
