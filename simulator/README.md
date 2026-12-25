# Tasc simulator

[Try encrypted profiles A–Z](https://sim.tasc.run/core/?secure=1#cartridge-lab). [Secure Storage](../docs/secure-storage.md) keeps each device private and lets guests unlock just the cartridge. Use synthetic data. Existing standard profiles remain unencrypted.

Open [Cartridges](https://sim.tasc.run/) to switch between Essential and Focus with browser versions of Notes, Clock and Timer. Open [System Core](https://sim.tasc.run/core/) to run the [Rust or TinyGo Core](wasm/) and the [firmware renderer](../firmware/main/ui.c) as WebAssembly. The browser presents the pixels and handles input and local storage. Core handles navigation, validation and confirmation of writes. The two Cores share one 512-byte note per simulated device. Cartridges has independent storage. Clearing site data removes the saved notes.

The [Cartridges display](cartridges.tsx) uses Tasc UI components compiled into the HTML inside `#screen`. Run `node simulator/cartridges.ts` from Core after editing the template. The keyboard and lab controls stay in [index.html](index.html). System Core renders [native TSX views](../src/ui/screens.tsx) through the same bitmap renderer as the firmware. See [generation and checks](../src/ui/#regenerate-and-verify).

In System Core, use **Event app slot** to switch between Timer, [Calculator](#calculator-in-system-core), [Ledger](#ledger-and-paged-data) and [Contacts](#contacts). **Home → Organizer** opens [Calendar, Clock and Tasks](#calendar). These apps use the same reviewed packages as local QEMU. To compare HTML controls with native pixels, try [Calculator in Tasc UI](https://ui.tasc.run/).

The header names the simulated **LILYGO T-Deck Pro**. In System Core, **Home → About** shows the same model. Expand **Device & display** for the [driver profile](../firmware/drivers/) and the features available in your session. Cartridges supplies Clock and Timer from the browser. With storage blocked, Cartridges keeps a temporary note in memory and Core leaves Notes closed.

Open **Home → Settings**. Tap the left or right arrow on **Text size** for 12, 14, 15 (default) or 17 px, or on **Theme** for System (default), Light or Dark. System follows the host appearance. With the simulated keyboard use Alt then E or X to move and Enter to cycle. Back returns to the Settings row on Home.

Use Settings on the device in both simulator modes. The separate **Device & display** panel controls the scale of the entire preview. Both Core builds share the theme under `tasc.core.theme`. **Not saved** means the choice may be lost on reload. [Tasc Terminal](../firmware/fonts/) scales the text, headers, menu rows, status lines and actions across the device. Both simulators on the same origin remember the size in `tasc.system.text-size.v1` when storage is available. The cartridge prototype also offers **Settings → Text** and uses the TrueType face with HTML controls. The physical key legends stay fixed.

From Home, open Status or About, then use Back to return to the selected row. The browser shows its own WebAssembly runtime and storage, while the firmware reports heap and board details. Press **N** on Home for Notes.

**Device & display** adjusts the entire device separately. **1:1** uses one CSS pixel per panel pixel where space allows. **Calibrate** lets you match 47.04 mm with a ruler. **Fit** uses the available space.

Save some text in Notes with Rust, switch to TinyGo, then open Notes again. Try the reverse direction and reload the tab. The [local firmware lab](https://lab.tasc.run/) separately tests the ESP32-S3 image, UART, App Manager and flash in QEMU.

Explore the interface in a browser before a board is available. The TypeScript simulator uses Core's theme and control tokens. The [firmware](../firmware/) boots separately in QEMU. The screen has a portrait 3:4 aspect ratio and scales to the viewport. It does not measure e-paper refresh, battery life or memory use.

## Virtual cartridges in System Core

[Insert a virtual cartridge](https://sim.tasc.run/core/#cartridge-lab) and open Calendar, Clock or Tasks from it. Save a note, eject, switch devices and insert again. Device A uses the original local storage keys. Device B has its own local state. Core selection and device selection are independent. Choose the app packages, note, agenda, Calculator history and Contacts separately. Use invented data. Standard files are unencrypted. [Secure Storage](../docs/secure-storage.md) uses separate experimental profiles. See [the walkthrough](../docs/virtual-cartridges.md) for read-only mode, installing locally, files and exchange with QEMU.

## Device and power in System Core

Open **Settings → Device**. Step through Display, Input, Services, Sensors and Radios with Prev and Next, the arrow keys or the simulated keyboard. **Ready** means available to an app that declared the feature. **Blocked** means a policy denies access. **Not ready** means the adapter has no active service. **Unsupported** means the target has no such capability.

In Hardware lab, choose **Fix**, open **Settings → Power** and select **5%** in the lab. Core blocks sensor access. Select **Charging** and check Sensors again. Battery saver starts automatically at 10% or less while unplugged. A manual sensor block survives charging and Core changes. **Sleep now** suspends virtual services until a key press or tap. This tests UI and policy only.

Choose **Partial preview** to inspect changed regions and the five-update limit. Turn **Touch off** to navigate with the keyboard, virtual buttons or a trackball. The trackball accepts a swipe or a tap. Reset simulation removes accessories and lab overrides. It keeps your saved preferences.

## Calculator in System Core

[Launch Calculator](https://sim.tasc.run/core/?app=calculator) or append `?app=calculator` to the local `/core/` URL. The fifth Home entry opens the selected event app, Timer, Calculator, Ledger or Contacts. Compare Rust v5 with Go v6 on either Core. Use the on-screen keys or move focus with the arrows and press Enter. Check `0.1+0.2=` → `0.3`, then clear and try `9/0=` → `Error`. A new digit starts a fresh calculation.

System Core runs the pinned [Calculator packages](../examples/calculator/) with the [native renderer](../firmware/main/ui.md). Calculator requires display and storage and requests `data.read` and `data.write`. The two releases share the last ten operations on each simulated device. Device A uses `tasc.app.calculator.data.v1` and B has separate storage. Saves are automatic when storage is available. A failed write or a change in another tab stops saving in this session. The live calculation resets on reload. The [query adapter](core/query.ts) evaluates SQL2 comparisons against the same typed rows. Choosing [Calculator history](../docs/virtual-cartridges.md#take-calculator-history-to-another-device) mounts a SQLite image through [WebAssembly](wasm/README.md#sqlite-on-a-virtual-cartridge). Download a copy while mounted or export the whole cartridge to use it in [local QEMU](../docs/sqlite.md).

Use **H** for older entries, **J** for newer ones and **R** to recall a result into the current operand. **C** resets the calculation. Clear history separately. On the simulated keyboard use **Alt** before each of **W E R**, **S D F** or **Z X C** for digits 1–9, and the dedicated **0** key for zero.

Use **Y** to copy the visible number and **V** to paste a decimal. The guest exchanges text through a 32-byte RAM buffer. The browser may ask for clipboard access or show a manual prompt. Your operating system controls the lifetime of text copied to its clipboard.

In QEMU, choose **Enable saving** after each install or update. Switching previews leaves local QEMU flash untouched. For installation, updates and removal use the [firmware monitor](../firmware/#calculator). The [web catalog](https://ui.tasc.run/) shows the same app alongside the shared controls.

## Calendar

**Home → Organizer** opens the shared launcher on either Core. The simulator starts with [Calendar](https://sim.tasc.run/core/?app=calendar), [Clock](https://sim.tasc.run/core/?app=clock) and [Tasks](https://sim.tasc.run/core/?app=tasks) installed. Expand **Organizer packages** to remove and reinstall an app. Its system records stay in this browser. Clearing site data removes them. Use sample data only.

Set the clock in **Settings → Date & time**. Try a simulated GPS fix in Hardware lab or enter a manual local time and UTC offset. In **Settings → Preferences** choose language, time and date formats, first weekday, notification priority and app permissions.

Open Calendar, review the release fingerprint and choose **Allow**. Choose **New**, type a title and accept the suggested date and time. Set the reminder to **10 minutes early** and save. Open **Organizer → Notifications** and choose **Dismiss**, then check **History**. Try an alarm in Clock and an undated checklist item in Tasks. All three apps share 32 slots. See the [controls and limits](../docs/calendar.md).

## Contacts

[Open Contacts](https://sim.tasc.run/core/?app=contacts) on either Core. Use synthetic data only. Rust v1 and Go v2 share up to 64 records in `tasc.app.contacts.data.v1` on this browser origin. Browser storage is unencrypted and independent of QEMU. Switching guests or reloading discards unfinished edits.

Select **Contacts** before inserting a [virtual cartridge](../docs/virtual-cartridges.md#take-contacts-to-another-device) to use its SQLite address book instead. The simulator saves confirmed edits automatically on writable media. You can select Calculator history on the same cartridge. Download either database while inserted or export both together after ejection.

Choose **New** or press **N**. Type `Ada Test`, press **Enter**, type `+12025550123` and press **Enter** again. On a phone, tap the active field for the system keyboard and use **OK** to advance or save. The simulated hardware keyboard also accepts these entries. Each field accepts up to 16 printable ASCII characters. A phone number accepts digits with an optional leading `+`. Characters append at the end. Use **Backspace** to correct them.

Press **F**, enter `ada` and confirm to search. Browse matches with the left and right arrows. **Esc** clears a filter or cancels an edit. Press **E** to edit the current entry. **D** asks for confirmation before deleting it. Use **Ctrl+C** or **Cmd+C** while browsing to copy the selected number. Contacts uses the guest’s clipboard buffer to accept text without automatically reading the system clipboard.

## Ledger and paged data

[Open Ledger](https://sim.tasc.run/core/?app=ledger) and select **8**, **Set**, **+1**, then **1st**. Expect `10000002251`. Reload and select **8** again. The [same packages](../examples/ledger/) also run in the SDK preview and in QEMU. Ledger’s eight pages share one 512-byte guest window. A query sees the selected page, including edits. A dirty page must be saved or its edits reverted before switching. Each event allows four actual page changes and eight queries. Preview checkpoints last until the app reloads.

The simulator adapter saves all pages and their schema together under the app’s existing origin-local key. Earlier browser records contain just 512 bytes, so the adapter can check their size and padding but cannot recover their original column names or types. Compatible legacy rows become page zero on a writable checkpoint. Later migrations check the stored descriptor and reject changes to the page count or existing tables. The browser keeps a copy of the pages in memory. Use local QEMU for firmware memory measurements.

## Timer and Hardware lab

In System Core, open **Home → Timer**. Use the arrows to select a duration, Enter to start or pause and Reset to return to the preset. The browser loads the [same Timer packages](../experiments/timer-wasm/) as the local monitor. It accepts only the pinned Rust and Go builds. Choosing a Core and choosing a guest are independent. Switch the guest in **Hardware lab → Timer package**.

Auto-save starts off. Enable it to save private progress in `tasc.app.timer.v1` on transitions and completion, without a write per second. A saved timer restores paused. Write permission is bound to the selected release. The two releases share progress and cannot read Notes through the event interface. Clearing site data removes progress.

Expand **Device & display** for the target panel and active output. Try the [Hardware lab](../firmware/drivers/#hardware-lab) to simulate unavailable storage, a stopped timer service, low battery, connectivity, a lost GNSS fix or a slow display. In Cartridges you can also eject and reinsert the virtual cartridge.

## Run

From the Core checkout, use Node.js 22.23.4 or newer.

```sh
node simulator/server.ts
```

Open [Cartridges](http://127.0.0.1:4177/) or [System Core](http://127.0.0.1:4177/core/). The server binds to loopback by default. Override `PORT` to change the port. If you set `HOST=0.0.0.0` inside a container, publish the port to loopback on the host. Use the [Workspace simulator service](https://github.com/tasc-run/workspace/blob/main/compose.yaml) for the read-only mounts, including the driver profile and app packages. Node strips types from browser modules at startup and serves them as JavaScript. Restart the server after editing the assets.

Run the model and HTTP tests without installing any packages.

```sh
node --test simulator/simulator.test.ts
```

## T-Deck Pro keyboard

Both modes follow the 35 keys in the [LILYGO reference photo](https://wiki.lilygo.cc/products/t-deck-series/t-deck-pro/index/image/t-deck-pro-1.jpg). On Home, press **N** to open Notes. Type on the virtual keys or use your computer keyboard. Tap Shift for a capital, Alt for the small legends or Sym for extra symbols and accented letters. Each layer applies to the next key. On a phone, enable **Use phone keyboard in Notes** to switch on the native keyboard.

Tap any menu item to open it. Inside an app the arrow on the left of the top bar goes back and the house on the right returns Home. In Organizer, Back can also return to a previous view.

| Action | Pro keycaps | Computer equivalent |
| --- | --- | --- |
| Move up or down in a menu | Alt then E (2) or X (8) | Up or Down |
| Open the selection | Enter | Enter |
| Go back | Alt then Backspace | Escape or Alt + Backspace |
| Return Home | Alt then Enter | Alt + Enter |

In Notes, Enter adds a line and Backspace removes a selection or the previous character. Alt then E or X types 2 or 8. Cartridge mode saves as you type. In Core mode press Save or Ctrl/Command + Enter. Unsaved Core edits require confirmation before leaving. Shortcuts and layers are software choices. The [first-board test](../docs/hardware/t-deck-pro.md) still needs to check the TCA8418 event mapping, modifiers and key repeat on a physical unit.

## Walkthrough

Use the [Cartridges demo](https://sim.tasc.run/) for these steps.

1. After the splash, press Enter to open Notes. Type a line, then press Escape to return Home. Use the up and down arrow keys to move through a menu. Tab and Shift+Tab reach the other controls. Enter inside the note creates a new line.
2. Select Cartridges and choose Focus, or press the Focus button beside the device. Open Timer, choose a duration and press Start. The timer continues when you leave Timer or switch cartridges. Pause, resume and reset from Timer.
3. Reopen Notes. The same text should appear. Switch back to Essential to see Clock, which uses the browser's local time.
4. In Settings, change the theme or choose System to follow the host. Restart simulator returns to the splash and clears the running timer.

The note, cartridge and theme use a single local storage entry, `tasc.simulator.v1`, scoped to the origin. Reloading clears the timer. If storage is unavailable or full, keep the page open to retain edits. Use disposable text on shared machines. Clear the note in Notes or remove the site's storage to erase it.

Essential and Focus are browser demonstrations. They do not load executable code from cartridge manifests. The [wordmark](wordmark.svg) and [symbol](symbol.svg) are copies of the [Workspace masters](https://github.com/tasc-run/workspace/tree/main/design-system) and remain subject to the [brand policy](https://github.com/tasc-run/.github/blob/main/BRAND.md).
