# Core contributors

Core contributors build the operating system, simulator, Tasc UI and device services.

<!-- tasc:credits -->

## Commit contributors

[@frnwtr](https://github.com/frnwtr)

[GitHub contributors](https://github.com/tasc-run/core/graphs/contributors) · [Request credit for testing, design or review](https://github.com/tasc-run/.github/blob/main/CONTRIBUTING.md#recognition)

<!-- /tasc:credits -->

## First contribution

Try a theme regression test. Read [resolveTheme](src/theme.ts) and add a case to [the theme tests](test/theme.test.ts) for a user who has selected Dark on a host that reports an unknown theme.

From the repository root with Node.js 22.23.4 or newer, run

```sh
node --test test/theme.test.ts
```

Expect `resolveTheme('dark', 'unknown').mode` to stay `dark`. The suite also compares both cartridge previews with their reference SVGs. This checks host rendering. Record physical display observations separately, with the board revision.

## Share your work

If you have a LILYGO T-Deck Pro, read [Core #1](https://github.com/tasc-run/core/issues/1) for the first-board protocol and run record. Keep the factory firmware in place for the baseline.

Search [Core issues](https://github.com/tasc-run/core/issues) before opening one. Fork the repository, create a branch and send a focused pull request linking the issue or RFC. Include the command you ran and what you observed.

[All Tasc contributors](https://tasc.run/contributors/) · [Contribution guide](https://github.com/tasc-run/.github/blob/main/CONTRIBUTING.md) · [Report a vulnerability privately](https://github.com/tasc-run/.github/blob/main/SECURITY.md)
