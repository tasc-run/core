// SPDX-License-Identifier: MPL-2.0
use super::*;

#[test]
fn find_mesh_routes_only_live_consented_reports() {
    let allowed = 1 | 2048;
    for (flags, age, hops, want) in [
        (4 | 128, 0, 0, 1),
        (4, 0, 0, 2),
        (4, 1, 0, 0),
        (4, 0, 1, 0),
        (8 | 128, 899, 0, 3),
        (8 | 128, 1, 1, 0),
        (8, 0, 0, 0),
        (16, 1, 1, 4),
        (16, 1, 2, 0),
        (32, 899, 2, 5),
        (32 | 1024, 0, 0, 0),
        (32 | 1024 | 256, 899, 2, 6),
        (64, 899, 2, 7),
        (64, 900, 2, 0),
        (64, 0, 3, 0),
        (64 | 32, 0, 0, 0),
    ] {
        let input = flags | allowed;
        assert_eq!(tasc_find_route(input, age, hops), want);
        for invalid in [
            input & !1,
            input & !2048,
            input | 2,
            input | 512,
            input | 4096,
        ] {
            assert_eq!(tasc_find_route(invalid, age, hops), 0);
        }
    }
}

#[test]
fn capability_masks() {
    let all = u32::MAX;
    let high = 1 << 31;
    assert_eq!(tasc_enabled(0, all, all), 0);
    assert_eq!(tasc_enabled(all, 0, all), 0);
    assert_eq!(tasc_enabled(all, all, 0), 0);
    let enabled = tasc_enabled(high | 7, high | 11, high | 13);
    assert_eq!(enabled, high | 1);
    assert_eq!(tasc_missing(enabled, 0), 0);
    assert_eq!(tasc_missing(enabled, high | 3), 2);
    assert_eq!(tasc_missing(1, high | 1), high);
}

struct Device {
    state: CoreState,
    draft: Note,
}

impl Device {
    fn boot(note: &[u8]) -> Self {
        let mut device = Self {
            state: CoreState {
                page: 0xff,
                selection: 0xff,
                storage: 0xff,
                note: [0xff; MAX + 1],
            },
            draft: [0xff; MAX + 1],
        };
        assert_eq!(device.step(BOOT, note), SHOW);
        device
    }

    fn step(&mut self, event: u32, bytes: &[u8]) -> u32 {
        unsafe {
            tasc_step(
                event,
                &mut self.state,
                bytes.as_ptr(),
                bytes.len() as u32,
                self.draft.as_mut_ptr(),
            )
        }
    }

    fn io_error(&mut self, event: u32) -> u32 {
        unsafe {
            tasc_step(
                event,
                &mut self.state,
                ptr::null(),
                u32::MAX,
                self.draft.as_mut_ptr(),
            )
        }
    }
}

#[test]
fn identity_layout_and_navigation() {
    assert_eq!(tasc_identity(), 1);
    assert_eq!(size_of::<CoreState>(), 516);
    assert_eq!(core::mem::offset_of!(CoreState, note), 3);
    let mut device = Device::boot(b"");
    for (line, action, page, selection) in [
        ("open", SHOW, STATUS, 0),
        ("up", UNKNOWN, STATUS, 0),
        ("back", SHOW, HOME, 0),
        ("up", SHOW, HOME, 5),
        ("open", SHOW, CALENDAR, 5),
        ("back", SHOW, HOME, 5),
        ("up", SHOW, HOME, 4),
        ("open", SHOW, TIMER, 4),
        ("back", SHOW, HOME, 4),
        ("up", SHOW, HOME, 3),
        ("up", SHOW, HOME, 2),
        ("open", SHOW, NOTES, 2),
        ("home", SHOW, HOME, 2),
        ("down", SHOW, HOME, 3),
        ("open", SHOW, SETTINGS, 0),
        ("left", TEXT_PREV, SETTINGS, 0),
        ("right", TEXT_NEXT, SETTINGS, 0),
        ("open", TEXT_NEXT, SETTINGS, 0),
        ("down", SHOW, SETTINGS, 1),
        ("left", THEME_PREV, SETTINGS, 1),
        ("right", THEME_NEXT, SETTINGS, 1),
        ("open", THEME_NEXT, SETTINGS, 1),
        ("up", SHOW, SETTINGS, 0),
        ("up", SHOW, SETTINGS, 6),
        ("open", SHOW, FINDER, 0),
        ("down", SHOW, FINDER, 1),
        ("left", SHOW, FINDER, 0),
        ("open", SHOW, FINDER, 0),
        ("back", SHOW, SETTINGS, 6),
        ("up", SHOW, SETTINGS, 5),
        ("right", SHOW, CALENDAR, 5),
        ("back", SHOW, HOME, 5),
        ("settings", SHOW, SETTINGS, 0),
        ("up", SHOW, SETTINGS, 6),
        ("up", SHOW, SETTINGS, 5),
        ("up", SHOW, SETTINGS, 4),
        ("open", SHOW, CLOCK, 0),
        ("back", SHOW, SETTINGS, 4),
        ("up", SHOW, SETTINGS, 3),
        ("up", SHOW, SETTINGS, 2),
        ("right", SHOW, DEVICE, 0),
        ("left", SHOW, DEVICE, 4),
        ("open", SHOW, DEVICE, 0),
        ("back", SHOW, SETTINGS, 2),
        ("down", SHOW, SETTINGS, 3),
        ("open", SHOW, POWER, 0),
        ("open", SAVER_TOGGLE, POWER, 0),
        ("sensors-toggle", SENSORS_TOGGLE, POWER, 1),
        ("saver-toggle", SAVER_TOGGLE, POWER, 0),
        ("down", SHOW, POWER, 1),
        ("left", SENSORS_TOGGLE, POWER, 1),
        ("back", SHOW, SETTINGS, 3),
        ("down", SHOW, SETTINGS, 4),
        ("clock", SHOW, CLOCK, 0),
        ("home", SHOW, HOME, 3),
        ("settings", SHOW, SETTINGS, 0),
        ("up", SHOW, SETTINGS, 6),
        ("up", SHOW, SETTINGS, 5),
        ("open", SHOW, CALENDAR, 5),
        ("settings", SHOW, SETTINGS, 0),
        ("up", SHOW, SETTINGS, 6),
        ("down", SHOW, SETTINGS, 0),
        ("theme-prev", THEME_PREV, SETTINGS, 1),
        ("text-next", TEXT_NEXT, SETTINGS, 0),
        ("theme-next", THEME_NEXT, SETTINGS, 1),
        ("text-prev", TEXT_PREV, SETTINGS, 0),
        ("back", SHOW, HOME, 3),
        ("text-next", UNKNOWN, HOME, 3),
        ("settings", SHOW, SETTINGS, 0),
        ("down", SHOW, SETTINGS, 1),
        ("home", SHOW, HOME, 3),
        ("down", SHOW, HOME, 4),
        ("down", SHOW, HOME, 5),
        ("calendar", SHOW, CALENDAR, 5),
        ("home", SHOW, HOME, 5),
        ("down", SHOW, HOME, 0),
        ("down", SHOW, HOME, 1),
        ("open", SHOW, ABOUT, 1),
        ("help", HELP, ABOUT, 1),
        ("frame", FRAME, ABOUT, 1),
        ("status", SHOW, STATUS, 1),
        ("splash", SHOW, SPLASH, 1),
        ("notes", SHOW, NOTES, 1),
        ("reboot", REBOOT, NOTES, 1),
        ("reboot now", UNKNOWN, NOTES, 1),
    ] {
        assert_eq!(device.step(COMMAND, line.as_bytes()), action, "{line}");
        assert_eq!(device.state.page, page);
        assert_eq!(device.state.selection, selection);
    }
}

#[test]
fn power_and_wake() {
    assert_eq!(tasc_power(0, 10), 48);
    assert_eq!(tasc_power(0, u32::MAX), 0);
    assert_eq!(tasc_power(8, 0), 8);
    assert_eq!(tasc_power(9, 100), 57);
    assert_eq!(tasc_power(2, 100), 34);
    assert_eq!(tasc_power(4, u32::MAX), 52);
    let mut device = Device::boot(b"keep");
    for line in ["power", "up", "open", "notes", "write discard", "down"] {
        assert_eq!(device.step(COMMAND, line.as_bytes()), SHOW);
    }
    assert_eq!(device.state.page, SLEEP);
    assert_eq!(device.step(COMMAND, b"wake"), SHOW);
    assert_eq!((device.state.page, device.state.selection), (HOME, 3));
    assert_eq!(&device.state.note[..5], b"keep\0");
}

#[test]
fn only_matching_readback_commits_an_edit() {
    let mut device = Device::boot(b"old");
    let text = "Caffè\nreboot\n🌍".as_bytes();
    assert_eq!(
        device.step(COMMAND, b"note set 43616666c3a80a7265626f6f740af09F8C8D"),
        WRITE
    );
    assert_eq!(device.state.page, HOME);
    assert_eq!(&device.state.note[..4], b"old\0");
    assert_eq!(&device.draft[..text.len()], text);
    assert_eq!(device.draft[text.len()], 0);
    assert_eq!(device.step(READBACK, text), SAVED);
    assert_eq!(device.state.page, NOTES);
    assert_eq!(device.state.note, device.draft);
    assert_eq!(device.step(COMMAND, b"note clear"), WRITE);
    assert_eq!(device.step(READBACK, b""), SAVED);
    assert_eq!(device.state.note, [0; MAX + 1]);
    assert_eq!(device.step(COMMAND, b"note clear"), SAVED);
}

#[test]
fn mismatch_or_driver_failure_disables_writes_until_boot() {
    let mut device = Device::boot(b"old");
    assert_eq!(device.step(COMMAND, b"write apple"), WRITE);
    assert_eq!(device.step(READBACK, b"app"), ERROR);
    assert_eq!(device.state.storage, 0);
    assert_eq!(&device.state.note[..4], b"old\0");
    assert_eq!(device.step(COMMAND, b"write old"), ERROR);
    assert_eq!(device.step(BOOT, b"apple"), SHOW);
    assert_eq!(device.step(COMMAND, b"write apple"), SAVED);
    assert_eq!(device.step(COMMAND, b"note clear"), WRITE);
    assert_eq!(device.io_error(READBACK), ERROR);
    assert_eq!(device.state.storage, 0);
    assert_eq!(device.io_error(BOOT), SHOW);
    assert_eq!(device.state.note, [0; MAX + 1]);
    assert_eq!(device.step(COMMAND, b"note clear"), ERROR);
    assert_eq!(device.step(COMMAND, b"notes"), SHOW);
}

#[test]
fn enforce_utf8_and_byte_limits_before_write() {
    let mut device = Device::boot(b"");
    let text = "è".repeat(256);
    assert_eq!(
        device.step(COMMAND, format!("write {text}").as_bytes()),
        WRITE
    );
    assert_eq!(device.step(READBACK, text.as_bytes()), SAVED);
    assert_eq!(device.state.note[MAX], 0);
    let hex = "c3a8".repeat(256);
    assert_eq!(
        device.step(COMMAND, format!("note set {hex}").as_bytes()),
        SAVED
    );
    assert_eq!(
        device.step(COMMAND, format!("note set {hex}31").as_bytes()),
        ERROR
    );
    for invalid in [
        "note set ",
        "note set gg",
        "note set 1",
        "note set 6100",
        "note set 1f",
        "note set 7f",
        "note set c29f",
        "note set e08080",
        "note set eda080",
        "note set f4908080",
        "write ",
        "write \r",
    ] {
        assert_eq!(device.step(COMMAND, invalid.as_bytes()), ERROR, "{invalid}");
    }
    assert_eq!(&device.state.note[..MAX], text.as_bytes());
    assert_eq!(device.state.storage, 1);
    assert_eq!(device.step(BOOT, b"\xff"), SHOW);
    assert_eq!(device.state.storage, 0);
}

#[test]
fn reject_missing_buffers_and_unknown_events() {
    let mut device = Device::boot(b"old");
    assert_eq!(device.step(99, b"reboot"), ERROR);
    unsafe {
        assert_eq!(
            tasc_step(BOOT, ptr::null_mut(), ptr::null(), 0, ptr::null_mut()),
            ERROR
        );
        assert_eq!(
            tasc_step(COMMAND, &mut device.state, ptr::null(), 2, ptr::null_mut()),
            ERROR
        );
        assert_eq!(
            tasc_step(
                COMMAND,
                &mut device.state,
                b"note clear".as_ptr(),
                10,
                ptr::null_mut()
            ),
            ERROR
        );
        assert_eq!(
            tasc_step(BOOT, &mut device.state, ptr::null(), 0, ptr::null_mut()),
            SHOW
        );
    }
    assert_eq!(device.state.note, [0; MAX + 1]);
    assert_eq!(device.state.storage, 1);
}

#[test]
fn utc_minutes() {
    for (stamp, expected) in [
        ("2000-01-01 00:00", 15778080),
        ("2000-02-29 23:59", 15864479),
        ("2028-02-29 12:19", 30590659),
        ("2099-12-31 23:59", 68374079),
        ("1999-12-31 23:59", 0),
        ("2100-01-01 00:00", 0),
        ("2027-02-29 00:00", 0),
        ("2028-04-31 00:00", 0),
        ("2028-00-01 00:00", 0),
        ("2028-12-00 00:00", 0),
        ("2028-02-29T12:19", 0),
        ("2028-02-29 24:00", 0),
        ("2028-02-29 12:60", 0),
        ("2028-02-29 12:0x", 0),
    ] {
        assert_eq!(unsafe { tasc_minute(stamp.as_ptr()) }, expected, "{stamp}");
    }
    assert_eq!(unsafe { tasc_minute(ptr::null()) }, 0);
}

#[derive(Default)]
struct Agenda([Appointment; 16]);

impl Agenda {
    fn call(&mut self, op: u32, slot: u32, now: u32) -> u32 {
        unsafe { tasc_agenda(op, self.0.as_mut_ptr().cast(), slot, ptr::null(), now) }
    }
    fn put(&mut self, slot: u32, entry: &Appointment) -> u32 {
        unsafe { tasc_agenda(1, self.0.as_mut_ptr().cast(), slot, entry.as_ptr(), 0) }
    }
}

fn appointment(stamp: &[u8; 16], reminder: u8) -> Appointment {
    let mut row = [0; 32];
    row[..16].copy_from_slice(stamp);
    row[16] = b'A';
    row[30] = reminder;
    row
}

#[test]
fn chronological_order_and_alarm_acknowledgement() {
    let mut book = Agenda::default();
    let mut row = appointment(b"2028-02-29 12:19", 10);
    let at = 30590659;
    row[31] = 1;
    assert_eq!(book.call(4, 0, 0), 0);
    assert_eq!(book.put(0, &row), 1);
    assert_eq!(book.call(4, 1, 0), 1);
    assert_eq!(book.put(0, &appointment(b"2028-02-29 12:09", 0)), 2);
    assert_eq!(book.put(0, &appointment(b"2028-02-29 12:19", 60)), 3);
    assert_eq!(book.put(0, &appointment(b"2028-02-29 11:00", 255)), 4);
    for (op, start, want) in [
        (4, 0, 4),
        (5, 0, 3),
        (4, 4, 2),
        (4, 2, 1),
        (4, 1, 3),
        (4, 3, 4),
        (5, 4, 3),
        (5, 3, 1),
    ] {
        assert_eq!(book.call(op, start, 0), want);
    }
    assert_eq!(book.call(6, 0, 0), 0);
    assert_eq!(book.call(6, 0, at - 61), 0);
    assert_eq!(book.call(6, 0, at - 60), 3);
    assert_eq!(book.call(6, 0, at), 3);
    assert_eq!(book.call(3, 3, 0), 3);
    assert_eq!(book.call(6, 0, at - 10), 1);
    assert_eq!(book.call(3, 1, 0), 1);
    row[16] = b'B';
    row[31] = 0;
    assert_eq!(book.put(1, &row), 1);
    assert_eq!(book.call(6, 0, at), 2);
    assert_eq!(book.call(3, 2, 0), 2);
    assert_eq!(book.call(6, 0, at), 0);
    row[30] = 0;
    assert_eq!(book.put(1, &row), 1);
    assert_eq!(book.call(6, 0, at), 1);
    assert_eq!(book.call(3, 1, 0), 1);
    row[15] = b'8';
    assert_eq!(book.put(1, &row), 1);
    assert_eq!(book.call(6, 0, at), 1);
}

#[test]
fn atomic_agenda_validation_and_reuse() {
    let mut book = Agenda::default();
    let row = appointment(b"2000-01-01 00:00", 0);
    assert_eq!(book.put(1, &row), 20);
    assert_eq!(book.call(2, 0, 0), 20);
    for i in 1..=16 {
        assert_eq!(book.put(0, &row), i);
    }
    let before = book.0;
    assert_eq!(book.put(0, &row), 19);
    for (index, value, code) in [
        (0, 0, 17),
        (16, b' ', 18),
        (16, 127, 18),
        (18, b'x', 18),
        (30, 1, 20),
    ] {
        let mut bad = row;
        bad[index] = value;
        assert_eq!(book.put(1, &bad), code);
    }
    assert_eq!(book.call(3, 17, 0), 20);
    assert_eq!(book.call(7, 1, 0), 20);
    assert_eq!(book.call(1, 1, 0), 20);
    assert_eq!(book.0, before);
    assert_eq!(book.call(2, 7, 0), 7);
    assert_eq!(book.0[6], [0; 32]);
    assert_eq!(book.put(0, &row), 7);
    assert_eq!(book.call(0, 0, 0), 0);
    book.0[15][31] = 2;
    let corrupt = book.0;
    for op in 0..=6 {
        assert_eq!(book.call(op, 1, u32::MAX), 20);
    }
    assert_eq!(book.0, corrupt);
}

#[test]
fn format_utc_and_reject_out_of_range_without_writing() {
    let mut stamp = [0; 16];
    for utc in (15778080..68374080).step_by(1440) {
        assert_eq!(unsafe { tasc_stamp(utc, stamp.as_mut_ptr()) }, 1);
        assert_eq!(minute(&stamp), utc);
    }
    assert_eq!(unsafe { tasc_stamp(68374079, stamp.as_mut_ptr()) }, 1);
    assert_eq!(&stamp, b"2099-12-31 23:59");
    for invalid in [0, 15778079, 68374080, u32::MAX] {
        assert_eq!(unsafe { tasc_stamp(invalid, stamp.as_mut_ptr()) }, 0);
        assert_eq!(&stamp, b"2099-12-31 23:59");
        assert_eq!(tasc_zone(35676200, 139650300, invalid), 1440);
    }
    assert_eq!(unsafe { tasc_stamp(15778080, ptr::null_mut()) }, 0);
}

#[test]
fn offline_zone_coverage_and_summer_time() {
    // At 01:00 UTC on 26 March and 29 October, 2028 (leap year).
    let spring = 30627420;
    let autumn = 30939900;
    for (lat, lon, base) in [
        (41902800, 12496400, 60),
        (45464200, 9190000, 60),
        (48856600, 2352200, 60),
        (52520000, 13405000, 60),
        (51507400, -127800, 0),
    ] {
        assert_eq!(tasc_zone(lat, lon, spring - 1), base);
        assert_eq!(tasc_zone(lat, lon, spring), base + 60);
        assert_eq!(tasc_zone(lat, lon, autumn - 1), base + 60);
        assert_eq!(tasc_zone(lat, lon, autumn), base);
    }
    assert_eq!(tasc_zone(35676200, 139650300, spring), 540);
    assert_eq!(tasc_zone(35676200, 139650300, autumn), 540);
    assert_eq!(tasc_zone(41902800 + 250000, 12496400 - 250000, spring), 120);
    assert_eq!(tasc_zone(41902800 + 250001, 12496400, spring), 1440);
    assert_eq!(tasc_zone(0, 0, spring), 1440);
    assert_eq!(tasc_zone(i32::MIN, i32::MAX, spring), 1440);
}

#[test]
fn international_transitions_and_fractional_offsets() {
    for (lat, lon, before, previous, next) in [
        (40712800, -74006000, 30607619, -300, -240),  // New York
        (-33868800, 151209300, 30636959, 660, 600),   // Sydney, April
        (-33868800, 151209300, 30899039, 600, 660),   // Sydney, October
        (47566667, -52716667, 15910770, -210, -150),  // St John's, 03:31 UTC
        (-13833333, -171733333, 22087319, -600, 840), // Apia, 2011 date line
    ] {
        assert_eq!(tasc_zone(lat, lon, before), previous);
        assert_eq!(tasc_zone(lat, lon, before + 1), next);
    }
    assert_eq!(tasc_zone(27717400, 85324000, 15778080), 345);
    assert_eq!(tasc_zone(-43950000, -176550000, 68374079), 825);
    assert_eq!(tasc_zone(41051389, -86603056, 30607619), 1440); // Conflicting areas
}
