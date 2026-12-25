# Calendar and device time

[Open Calendar](https://sim.tasc.run/core/?app=calendar) or choose **Calendar** on Home. This built-in app uses the time, agenda and notification services in Rust Core and TinyGo Core. It leaves the installable app slot available. Both implementations draw the same 240 × 320 monochrome interface.

Use sample appointments only. The browser and local QEMU each keep a separate, unencrypted copy. There is no upload, account, push service or calendar sync.

## Set the clock

Open **Settings → Date & time**. Use **Source** to switch modes. Save applies the changes to the virtual device and returns to Settings. Cancel leaves the previous clock intact.

- **GPS auto** uses the simulated receiver’s UTC reading and resolves the local offset on the device. Expand **Hardware lab** in the simulator or the GPS section in the QEMU monitor and select Rome, London or Tokyo. No browser location access is requested. Both labs supply the computer’s UTC as the synthetic time sample.
- Without a fix, or with sensors blocked, Core uses the host clock and your saved fallback offset. An unknown position can still supply UTC. Adjust the fallback with the minus and plus controls. With an active known fix, the offset row shows the fallback while you edit it.
- **Manual** lets you set the local date, time and fixed UTC offset. Enter eight digits for the date and four for the time, for example `20280229` and `1030`. Offset steps are 15 minutes from UTC−12 to UTC+14. Changing only the offset preserves the instant. Manual mode stores a difference from the host clock so time advances across restarts. It does not change the computer clock.

The offline resolver recognizes test areas within 0.25 degrees of the configured centers of Rome, Milan, Paris, Berlin, London and Tokyo. It uses the current European seasonal rule and a fixed offset for Tokyo. It is an experimental regional lookup, with no global boundary map or historical timezone database. A fixed manual offset never changes automatically. The physical GNSS receiver and battery-backed clock remain untested.

## Schedule an appointment

1. Choose **New** or press **N**. Type a title of 1–14 printable ASCII characters. Use **Next** or Enter to advance.
2. Enter the local date and time or accept the defaults. The first character replaces a prefilled field. Use Backspace to correct a digit. The virtual T-Deck uses **Alt** before each digit.
3. Choose a reminder with the arrows. The choices are at the start, 10 minutes before, one hour before or off. Choose **Save**.
4. Use the arrows to browse chronologically. **Edit** (**E**) changes the selected appointment and **Del** (**D**) asks for confirmation. **Esc** cancels a draft.

Core stores up to 16 one-time appointments, with minute precision from 2000 to 2099. Each time is stored in UTC. Changing the zone changes how an appointment is displayed. A skipped local time during a spring transition cannot be saved. If the clock repeats an hour in autumn, editing only the title keeps the original instant. The same applies if GPS reception changes during the edit.

## Receive reminders

Return to Home. A due reminder shows the title and local time. Tap it to open the appointment, then choose **Ack** or press **F**. Acknowledgement survives restart and Core changes. A schedule or lead-time change rearms the reminder. With multiple due appointments Core selects the earliest pending alarm first.

Home, Status, About and Device show a banner. A bell in the header leaves editing controls accessible in Notes, Settings, Power, Date & time and the event app. Sleep does not wake the device. Overdue reminders appear when the device resumes or the simulator reopens. Closing the browser does not produce OS notifications.

## Verify locally

From the sibling [Workspace](https://github.com/tasc-run/workspace) checkout, build both firmware images once with `pnpm firmware:test`. Run `pnpm firmware:calendar` on those frozen images. The [test](../tools/emulator/calendar.mjs) uses disposable flash and compares actual firmware frames with the browser renderer. It tests both directions of the Core switch. Run `TASC_FROZEN=1 pnpm firmware:screen` for the [interactive monitor](http://127.0.0.1:4178/).

A bare serial session starts without a trusted wall clock. Supply `sync 2028-02-29 08:00` in UTC. Use `gps-rome` and `fixutc 2028-02-29 08:05` to inject a separate synthetic receiver time. `gps-off` withdraws the fix. The clock advances from monotonic ticks between samples. These commands target QEMU only.

## Implementation boundary

The [native ABI](../firmware/main/core.h) exposes four allocation-free functions to system clients. The [browser driver](../simulator/wasm/driver.ts) calls the same functions in WebAssembly.

| Service | Purpose |
| --- | --- |
| `tasc_minute` and `tasc_stamp` | Validate and convert Gregorian timestamps and unsigned Unix minutes. |
| `tasc_zone` | Resolve a signed minute offset for a UTC instant and latitude/longitude in microdegrees. The value 1440 requests fallback. |
| `tasc_agenda` | Validate, insert, edit, remove, acknowledge, navigate or select the next due reminder. |

The system owns a 512-byte record array in NVS (`calendar/agenda_v1`) and a separate time preference record (`calendar/clock_v1`). The simulator uses `tasc.core.calendar.v1` and `tasc.core.clock.v1`. No coordinates are stored in the preferences. The [decision](https://github.com/tasc-run/specs/blob/main/decisions/0008-calendar.md) describes the format. Installable WebAssembly guests have no direct read or write access to this shared address space.
