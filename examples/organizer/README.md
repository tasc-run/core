# Calendar, Clock and Tasks

These three examples are installable Rust guests. The [shared source](main.rs) handles navigation, editing and presentation. Each app has its own manifest, service declaration, ordinary TUI1 fallback and release digest. The SDK sets the app category at compile time. The checkout needs symbolic link support for each app's `main.rs`.

| Package | Main screen | Right soft key |
| --- | --- | --- |
| [Calendar](../calendar/dist/calendar.tasc) | Appointments in local time | Month, then Week, then List |
| [Clock](../clock/dist/clock.tasc) | Alarms and running timer deadlines | Stopwatch, then Timer, then World |
| [Tasks](../tasks/dist/tasks.tasc) | Deadlines, then undated tasks | Toggle completion |

Core supplies an offline clock, a filtered snapshot of up to 32 slots shared by the three categories, persistent writes and notifications. The apps request changes through the [SDK service bindings](../../sdk/#organizer-services). The host can reject a request. Uninstalling a package leaves its category's records with Core.

## Install and try

Use the compatible [local QEMU monitor](http://127.0.0.1:4178/) and test flash. Start from the Core root. Run one command at a time and review access on the device. Opening the next package switches away from the previous editor.

```sh
sdk/tasc install examples/calendar/dist/calendar.tasc
sdk/tasc install examples/clock/dist/clock.tasc
sdk/tasc install examples/tasks/dist/tasks.tasc
```

The device needs a valid clock. Compare the release fingerprint on first launch. Choose **Allow** to edit and receive alerts or **Read** to browse. Review grants in Organizer preferences. An updated release has its own fingerprint and requires fresh approval.

Use the three on-screen commands or their corresponding soft keys. Enter selects the middle command. Up and Down move through a list. Back cancels editing and returns to the list or leaves a top-level screen. The simple SDK preview and earlier TUI1 hosts show the fallback prompt. Use the [Core simulator](https://sim.tasc.run/core/) or QEMU for service interactions.

### Calendar

1. Choose **New**, type a title and select **Next**. Titles hold up to 79 UTF-8 bytes. Hardware font coverage limits which characters can be drawn. Backspace removes one Unicode code point.
2. Enter eight digits for the date (`YYYYMMDD`) and four for the time (`HHMM`, 24-hour). Leave each field untouched to accept the displayed default, initially five minutes ahead. Local date and clock preferences affect display. Invalid dates and nonexistent local times are rejected.
3. Choose an alert at the start, ten minutes early, one hour early or off. Select a single occurrence, daily, weekly or monthly repeat and choose **Save**.
4. Choose **Open** on an item to edit it, acknowledge an alert or delete with confirmation. A rejected write leaves the form open so you can correct it.
5. Choose **Month** for a six-row calendar. An asterisk marks dates with a stored occurrence. The focus marker appears on an unmarked day. **Week** shows the earliest stored item each day and a plus sign when others exist. Use **Prev** and **Next** to change periods or Up and Down to move a day. The views show the stored occurrence of a repeating event. They do not generate future copies of a series.

### Tasks

Use **New** and enter a title. On the date step choose **No due** to save an undated task or continue through the date, time and reminder steps. Choose **Done** or **Undo** in the list or detail view. A recurring task can advance to the next occurrence when completed. Open an item to edit or delete it.

### Clock

Use **New** to add an alarm. The editable default title is Alarm. Select a local date and time, alert lead and repeat pattern for each alarm.

- **Watch** opens a stopwatch using device uptime in seconds. Select **Start**, **Pause** or **Reset**. Stopwatch state belongs to this open session.
- **Timer** accepts 1–1,440 minutes. **Start** submits a deadline to Core at minute resolution. It appears in the alarm list and uses Core notifications. Sleep and wake follow device policy.
- **World** shows local times in Rome, London, Tokyo, New York and Sydney. A day marker indicates the previous or following date relative to this device.

## Rebuild and verify

The checked-in releases use Rust 1.99.1 with the `wasm32-unknown-unknown` target. To issue an update, pass a higher revision to `sdk/tasc build`. Install the resulting file from the app's `build/` directory. A compatible runtime accepts releases without a firmware rebuild.

```sh
for app in calendar clock tasks; do
  sdk/tasc build "examples/$app"
  cmp "examples/$app/build/$app.tasc" "examples/$app/dist/$app.tasc"
done
node --test examples/organizer/organizer.test.ts
docker run --rm --network none -v "$PWD":/project:ro --entrypoint sh \
  tasc-local/firmware:dual-idf-6.1.1-sqlite-3.55.0 examples/organizer/check-vm.sh
```

The Node suite executes the shipped Wasm modules against synthetic records. The Docker smoke test uses the firmware image's pinned wasm3 interpreter, an 8 KiB interpreter stack, a 64 KiB memory page and full 32-slot snapshots. It checks per-callback gas use with long titles and reports the peak for each app. These checks complement the dual-Core QEMU runs.
