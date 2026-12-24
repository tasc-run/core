// SPDX-License-Identifier: MPL-2.0
use super::*;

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
