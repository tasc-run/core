<img align="right" width="76" height="76" alt="" src="https://raw.githubusercontent.com/tasc-run/workspace/main/design-system/identity/core.svg">

# Tasc / Core

Core is the modular operating system behind [Tasc](https://tasc.run/). Run [System Core](https://sim.tasc.run/core/) in your browser or boot the [ESP32-S3 firmware](firmware/) in local QEMU.

[Project page](https://core.tasc.run/) · [Documentation](docs/index.md) · [Roadmap](https://github.com/orgs/tasc-run/projects/1) · [Discussions](https://github.com/tasc-run/.github/discussions) · [Contributing](https://github.com/tasc-run/.github/blob/main/CONTRIBUTING.md) · [Contributors](CONTRIBUTORS.md)

## Project status

**Early development — establishing the foundations.**

Choose the reference Rust Core or the experimental TinyGo Core independently of the app language. Both implementations use the same driver interface. In the [browser](simulator/wasm/), the Core and native renderer compile to WebAssembly. In QEMU, both firmware builds share C drivers and run the bundled [Rust and Go Notes apps](experiments/notes-wasm/) against one persistent note. Physical T-Deck Pro validation is [still ahead](docs/hardware/t-deck-pro.md).

## Run the same apps in a browser and QEMU

System Core loads reviewed WebAssembly packages for [Timer](experiments/timer-wasm/), [Calculator](examples/calculator/), Ledger, Contacts and the three Organizer apps. In the [local firmware lab](https://lab.tasc.run/), [App Manager](firmware/#app-manager) can install, launch, update and remove these and other trusted [`.tasc` packages](firmware/apps/) without rebuilding the firmware.

Try [Calculator in the UI catalog](https://ui.tasc.run/) or [open it in System Core](https://sim.tasc.run/core/?app=calculator). It keeps the last ten operations and a completion counter. Firmware uses [typed queries](sdk/#versioned-tables-and-typed-queries) in a [private SQLite database](docs/sqlite.md). Choose **Enable saving** after each install or update in QEMU. The browser saves locally by default.

Open **Home → Organizer** to try [Calendar](https://sim.tasc.run/core/?app=calendar), [Clock](https://sim.tasc.run/core/?app=clock) and [Tasks](https://sim.tasc.run/core/?app=tasks). These installable WebAssembly packages share system scheduling and notifications. Use **Settings → Preferences** to manage language, formats, app permissions, priority, quiet mode and simulated wake. **Date & time** accepts a manual clock or simulated GPS with an [offline time-zone table](docs/time-zones.md).

The simulator starts with the three packages installed. In local QEMU, install them from **App Manager → Organizer** on compatible firmware. Try a repeating appointment, an alarm and a checklist. The 32 shared records survive app removal. See the [usage guide](docs/calendar.md) and [SQLite upgrade and recovery notes](docs/organizer-storage.md). Use sample data only.

[Contacts](examples/contacts/) stores up to 64 synthetic names and numbers. [Try search and editing](https://sim.tasc.run/core/?app=contacts) or update from Rust to Go in local QEMU and check that the directory survives a restart.

[Ledger](examples/ledger/) shows how to page through 256 sample entries with a 512-byte guest buffer. [Try it in System Core](https://sim.tasc.run/core/?app=ledger) or run the [SQLite persistence and memory checks](docs/sqlite.md#paged-access-with-ledger) in local QEMU. The [capacity test](examples/ledger/capacity/) uses the same buffer for 2,048 entries across 64 pages.

### Offline travel and radio tests

Try [Pack](https://sim.tasc.run/core/?app=pack) for a reusable packing list and [Units](https://sim.tasc.run/core/?app=units) for offline conversions. In the [Field lab](docs/field-lab.md) read a simulated fix in [Trail](https://sim.tasc.run/core/?app=trail), exchange short messages in [Mesh](https://sim.tasc.run/core/?app=mesh) or review a one-shot test position in [Find Me](https://sim.tasc.run/core/?app=find-me).

The browser only links virtual devices. The [USB bridge](tools/board/mesh/) targets separate Meshtastic and MeshCore companions. The [T-Deck Pro bench](firmware/drivers/gnss/) adds an onboard receiver and a read-only radio status check. GPS, USB and RF operation still need hardware validation. Find Me cannot contact emergency services.

## Declarative UI and device services

[System templates](src/ui/) describe screens in TSX, including Notes, Timer and the sheets used by Organizer. The [app SDK](sdk/) accepts a smaller [TSX layout](examples/calculator/ui.tsx) for Calculator, Ledger and Contacts. Apps declare text, buttons and actions. The host handles layout, focus, input and rendering.

The [device profile](firmware/drivers/) identifies the LILYGO T-Deck Pro. Open **Device & display** to see which features the current session provides. Both cores check app requirements before activation. The browser’s **Hardware lab** can simulate service failures and sensor states. Physical sensor and radio drivers still need hardware work.

[Tasc UI](firmware/main/ui.md) draws a 240 × 320 monochrome frame in System Core and local QEMU. Open **Home → Settings** to choose 12, 14, 15 or 17 px for [Tasc Terminal](firmware/fonts/) and a System, Light or Dark theme. Both settings survive restarts and Core switches. Open **Device** to check what an app can use and **Power** to control sensor access or try simulated sleep. Native controls and [Astro components](https://github.com/tasc-run/web/tree/main/src/components) share a [design contract](src/ui/components.json).

[Find my device](https://sim.tasc.run/core/?app=finder) in Settings lets you approve a virtual phone, ring the device and test a separation alert. [Tasc Link · Nearby](docs/nearby.md) runs locally in the browser and QEMU. With a phone approved, tap **Enable LoRa** to try [Tasc Find](docs/find-network.md) and its two optional repeaters. [Tasc Node](firmware/relay/) is a separate wired bench target. Real Bluetooth, LoRa delivery and remote location remain unavailable.

## Virtual cartridges

Use [Virtual cartridge](https://sim.tasc.run/core/#cartridge-lab) to take Calendar, Clock and Tasks from Device A to B. Choose the app packages, note, agenda, Calculator history and Contacts independently. Calculator and Contacts stay installed and can open separate SQLite files on the cartridge. [Try the round trip in the simulator and local QEMU](docs/virtual-cartridges.md) with sample data. Standard images are unencrypted. [Secure Storage](docs/secure-storage.md) adds [encrypted profiles A–Z](https://sim.tasc.run/core/?secure=1#cartridge-lab) and guest access with the cartridge code alone.

The [native cartridge driver](firmware/drivers/cartridge/) uses the same encrypted image in QEMU and in the [T-Deck Pro builds](firmware/#experimental-t-deck-pro-builds). Real microSD access, board memory and power-loss recovery await [hardware validation](https://github.com/tasc-run/core/issues/1).

The separate [Cartridges demo](https://sim.tasc.run/) switches between Essential and Focus with browser versions of Notes, Clock and Timer. It has its own note and does not open virtual cartridge files. See [the feature roadmap](https://github.com/tasc-run/specs/blob/main/docs/roadmap.md) for physical media, broader UI composition and optional sync.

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

The [Link envelope](simulator/find-link.ts) and [Gateway queue](simulator/find-gateway.ts) are synchronized from their upstream Apache-2.0 repositories by Workspace. See [the Apache license](LICENSES/Apache-2.0.txt).

Original Core source, tests, UI contracts, themes and code examples, including
snippets in documentation, are covered by the [Mozilla Public License 2.0](LICENSE)
(`MPL-2.0`). This Source Code Form is subject to the terms of the Mozilla Public
License, v. 2.0. If a copy of the MPL was not distributed with this file, you
can obtain one at https://mozilla.org/MPL/2.0/.

Original documentation and specifications are under [CC BY 4.0](LICENSES/CC-BY-4.0.txt).

The Tasc name, logos, illustrations and other visual assets are reserved under
the [brand policy](https://github.com/tasc-run/.github/blob/main/BRAND.md).
Third-party material, including fonts and dependencies, retains its own terms. [SQLite](https://sqlite.org/copyright.html) is in the public domain.
