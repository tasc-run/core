# Calendar, Clock and Tasks

Use **Home → Organizer** to open Calendar, Clock, Tasks, Notifications or Preferences. In Italian, start at **Agenda**. The first three entries launch installable WebAssembly packages. Core keeps time, stores records and checks reminders when the app is closed.

Use sample data. The simulator and local QEMU flash keep separate, unencrypted copies. There is no account, sync or external notification service.

## Install and authorize

The new service requires a compatible runtime on each Core. After that upgrade you can install, update and remove the three apps independently without rebuilding the firmware.

In the [browser simulator](https://sim.tasc.run/core/), [Calendar](https://sim.tasc.run/core/?app=calendar), [Clock](https://sim.tasc.run/core/?app=clock) and [Tasks](https://sim.tasc.run/core/?app=tasks) start installed. Expand **Organizer packages** to remove and reinstall a sample app. The three actions at the bottom are also available on a computer keyboard through `[`, Enter and `]` in the browser or F1, Enter and F2 in the QEMU monitor.

1. In the [local QEMU monitor](http://127.0.0.1:4178/), open **App Manager → Choose .tasc file**. Select [calendar.tasc](../examples/calendar/dist/calendar.tasc), [clock.tasc](../examples/clock/dist/clock.tasc) or [tasks.tasc](../examples/tasks/dist/tasks.tasc) from your Core checkout. Check the ID, revision and digest, then choose **Install**. An update needs a newer revision of the same ID.
2. Launch the package from Organizer. If you see **Set the clock first**, set a time source below. If you see **Install in App Manager**, check installation and device requirements.
3. Review the release fingerprint. Choose **Allow** for read, write and notification access in that category, **Read** to browse only, or **Back** to leave. A different package digest requires a new decision. The fingerprint identifies the bytes you approved. Install trusted builds only.
4. To change a grant, open **Settings → Preferences → App permissions**. **Next** changes category, **Select** changes permission and **Toggle** applies it. Turning off read also revokes write and notifications. With notifications off, choose a silent reminder when saving a record.

The system database survives a package removal or Core switch. The simulator imports a valid legacy browser agenda from `tasc.core.calendar.v1` into `tasc.core.organizer.v1` on first use. The first firmware load imports an existing valid 16-slot agenda once, retaining slot numbers, UTC instants, titles, lead times and acknowledgments. It leaves the original NVS blob intact. See [storage and recovery](organizer-storage.md) before upgrading an existing virtual device.

## Set the clock

Open **Settings → Date & time**. Use **Source** to switch modes. Save applies the changes to the virtual device. Cancel leaves the previous clock intact.

- **GPS auto** uses the simulated receiver’s UTC reading. Choose a sample location in **Hardware lab** in the [simulator](https://sim.tasc.run/core/) or the GPS section in the QEMU monitor. Both labs supply synthetic samples. No browser location access is requested.
- Without a fix, or with sensors blocked, Core uses host UTC and the saved fallback offset. An unknown position can still supply UTC. Adjust the fallback with the minus and plus controls.
- **Manual** lets you set the local date, time and fixed UTC offset. Enter eight digits for the date and four for the time, for example `20280229` and `1030`. Offset steps are 15 minutes from UTC−12 to UTC+14. Changing only the offset preserves the instant. Manual mode stores a difference from the host clock so time advances across restarts. It leaves the computer clock unchanged.

The [offline time-zone table](time-zones.md) covers small areas around 444 reference points. Coverage is approximate near borders and absent between many areas. Automatic mode applies the stored seasonal rules at the appointment’s UTC instant. A manual offset remains fixed. Physical GNSS, RTC drift and wake behavior need hardware validation.

**Settings → Preferences** also controls English or Italian, 12/24-hour time, month/day or day/month display, and Sunday or Monday as the start of the week. These settings apply to Organizer and its apps. Some system screens still use English. Date and time entry always use `YYYYMMDD` and 24-hour `HHMM`.

## Schedule an appointment

1. Open **Calendar → New**. Enter a nonblank title of up to 79 UTF-8 bytes. Accents and other multibyte characters use more than one byte. Font coverage varies. Choose **Next** to advance.
2. Enter a local date and time or accept the defaults. New appointments start five minutes from now. The first typed character replaces a prefilled field. Use Backspace to correct a digit.
3. Choose a reminder at the start, 10 minutes early, one hour early or off. Choose **Next**. Select a single occurrence, daily, weekly or monthly repeat. Choose **Save**.
4. Use up and down to select an entry. Choose **Open** for **Edit**, **Ack** or **Delete**. Confirm deletion on the second screen.
5. From the list choose **Month**. An asterisk marks a day with a stored appointment. Choose **Week** for the first title on each day. A plus sign indicates additional entries. Use **Prev** and **Next** to change the displayed period.

The 32 slots are shared with Clock and Tasks. Each timed item stores one UTC instant with minute precision from 2000 to 2099. Changing zones changes its displayed local time. A skipped local time during a spring transition cannot be saved. A newly entered repeated hour resolves to its first occurrence.

A recurring reminder advances when acknowledged. The month and week views show the stored occurrence. For example, a monthly appointment on January 31 advances to February 28 or 29, then back to March 31. Missed intervals are skipped. A silent record has no reminder to advance it.

## Use Clock and Tasks

- **Clock → New** adds an alarm with an optional repeat. You can keep multiple alarms. **Watch** opens the stopwatch with start, pause and reset. The stopwatch is local to the current app session.
- From the stopwatch, **Timer** accepts 1–1,440 minutes. **Start** schedules a reminder. **World** shows Rome, London, Tokyo, New York and Sydney, with a day difference when applicable.
- **Tasks → New** creates a checklist item. Choose **No due** on the date screen to save an undated item without an alert. Otherwise continue through date, time, reminder and repeat. The right-hand action on the list toggles completion. Open an item to edit or delete it.

## Receive reminders

**Organizer → Notifications** lists due reminders. Choose **Dismiss** to acknowledge one or **History** to review acknowledgments. Each item retains its latest acknowledgment. Deleting the item removes that history. Acknowledgment survives a restart and a Core switch.

In **Preferences**, **Priority** promotes a category before the earliest due reminder. **Quiet** suppresses banners and automatic wake. You can still review due items in Notifications. **Wake** allows a due alert to leave simulated sleep while the runtime is active. The browser cannot wake a closed tab or deliver operating-system alerts. Overdue items are checked again when Core resumes.

## Virtual cartridges

In [Virtual cartridge](virtual-cartridges.md#choose-a-source), select **Use cartridge apps** to run the three reviewed releases without installing them. Choose **Portable agenda** independently to take appointments, alarms, timers and tasks to another device. Ejecting restores the local agenda and ends grants for cartridge apps or data. Portable reminders leave with the cartridge.

## Verify locally

From the sibling [Workspace](https://github.com/tasc-run/workspace) checkout, use `pnpm firmware:test` to build compatible images. Run `pnpm firmware:calendar` on those frozen images, then `TASC_FROZEN=1 pnpm firmware:screen` for the interactive monitor. The [QEMU test](../tools/emulator/calendar.mjs) uses disposable flash. Keep the emulator images off physical hardware.

A bare serial session needs a UTC sample such as `sync 2028-02-29 08:00`. Try `gps-rome` and `fixutc 2028-02-29 08:05` to inject a separate synthetic receiver time. `gps-off` withdraws the fix. The clock advances from monotonic ticks between samples.

From Core, run `node --test examples/organizer/organizer.test.ts tools/emulator/flash.test.mjs` to exercise the guest packages and flash migration. The firmware suite also runs [host service tests](../firmware/test/organizer_test.c) against both Core libraries. See the [service decision](https://github.com/tasc-run/specs/blob/main/decisions/0009-organizer.md) and [SDK bindings](../sdk/services.ts).
