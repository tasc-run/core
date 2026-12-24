// SPDX-License-Identifier: MPL-2.0
#![cfg_attr(not(test), no_std)]
#![deny(unsafe_op_in_unsafe_fn)]

use core::{ptr, slice, str};

const MAX: usize = 512;
type Note = [u8; MAX + 1];

#[repr(C)]
pub struct CoreState {
    page: u8,
    selection: u8,
    storage: u8,
    note: Note,
}

const SPLASH: u8 = 0;
const HOME: u8 = 1;
const STATUS: u8 = 2;
const ABOUT: u8 = 3;
const NOTES: u8 = 4;
const SETTINGS: u8 = 5;
const TIMER: u8 = 6;
const DEVICE: u8 = 7;
const POWER: u8 = 8;
const SLEEP: u8 = 9;
const MENU: [u8; 5] = [STATUS, ABOUT, NOTES, SETTINGS, TIMER];

const BOOT: u32 = 0;
const COMMAND: u32 = 1;
const READBACK: u32 = 2;

const SHOW: u32 = 1;
const HELP: u32 = 2;
const FRAME: u32 = 3;
const REBOOT: u32 = 4;
const UNKNOWN: u32 = 5;
const WRITE: u32 = 6;
const SAVED: u32 = 7;
const ERROR: u32 = 8;
const TEXT_PREV: u32 = 9;
const TEXT_NEXT: u32 = 10;
const THEME_PREV: u32 = 11;
const THEME_NEXT: u32 = 12;
const SAVER_TOGGLE: u32 = 13;
const SENSORS_TOGGLE: u32 = 14;

#[cfg(not(test))]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    extern "C" {
        fn abort() -> !;
    }
    // ESP-IDF provides abort(). Never unwind through the driver boundary.
    unsafe { abort() }
}

fn valid(bytes: &[u8]) -> bool {
    bytes.len() <= MAX
        && str::from_utf8(bytes)
            .is_ok_and(|text| text.chars().all(|c| c == '\n' || !c.is_control()))
}

fn digit(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn edit(line: &[u8], draft: &mut Note) -> Option<usize> {
    let len = if let Some(hex) = line.strip_prefix(b"note set ") {
        let (pairs, rest) = hex.as_chunks::<2>();
        if pairs.is_empty() || pairs.len() > MAX || !rest.is_empty() {
            return None;
        }
        for (byte, &[high, low]) in draft.iter_mut().zip(pairs) {
            *byte = (digit(high)? << 4) | digit(low)?;
        }
        pairs.len()
    } else if let Some(text) = line.strip_prefix(b"write ") {
        if text.is_empty() || text.len() > MAX {
            return None;
        }
        draft[..text.len()].copy_from_slice(text);
        text.len()
    } else if line == b"note clear" {
        0
    } else {
        return None;
    };
    valid(&draft[..len]).then_some(len)
}

fn command(state: &mut CoreState, line: &[u8]) -> u32 {
    state.page = match line {
        b"help" => return HELP,
        b"frame" => return FRAME,
        b"reboot" => return REBOOT,
        b"wake" | b"open" | b"back" | b"home" if state.page == SLEEP => {
            state.selection = SETTINGS - STATUS;
            HOME
        }
        _ if state.page == SLEEP => return SHOW,
        b"back" if matches!(state.page, DEVICE | POWER) => {
            state.selection = if state.page == DEVICE { 2 } else { 3 };
            state.page = SETTINGS;
            return SHOW;
        }
        b"home" | b"back" => {
            if matches!(state.page, SETTINGS | DEVICE | POWER) {
                state.selection = SETTINGS - STATUS;
            } else if state.page == TIMER {
                state.selection = TIMER - STATUS;
            }
            HOME
        }
        b"splash" => SPLASH,
        b"status" => STATUS,
        b"notes" => NOTES,
        b"settings" => SETTINGS,
        b"timer" => TIMER,
        b"device" => DEVICE,
        b"power" => POWER,
        b"sleep" if matches!(state.page, HOME | POWER) => SLEEP,
        b"up" | b"down" if state.page == HOME => {
            let delta = if line == b"up" { MENU.len() - 1 } else { 1 };
            state.selection = ((state.selection as usize + delta) % MENU.len()) as u8;
            HOME
        }
        b"open" if state.page == HOME => {
            let Some(&page) = MENU.get(state.selection as usize) else {
                return ERROR;
            };
            page
        }
        b"open" | b"right" if state.page == SETTINGS && state.selection == 2 => DEVICE,
        b"open" | b"right" if state.page == SETTINGS && state.selection == 3 => POWER,
        _ if state.page == SETTINGS => return settings_command(state, line),
        b"left" | b"up" if state.page == DEVICE => {
            state.selection = (state.selection + 4) % 5;
            return SHOW;
        }
        b"right" | b"down" | b"open" if state.page == DEVICE => {
            state.selection = (state.selection + 1) % 5;
            return SHOW;
        }
        b"open" | b"left" | b"right" if state.page == POWER && state.selection == 2 => SLEEP,
        _ if state.page == POWER => return power_command(state, line),
        _ => return UNKNOWN,
    };
    if matches!(state.page, SETTINGS | DEVICE | POWER | SLEEP) {
        state.selection = 0;
    }
    SHOW
}

fn settings_command(state: &mut CoreState, line: &[u8]) -> u32 {
    let (row, action) = match line {
        b"up" => ((state.selection + 3) % 4, SHOW),
        b"down" => ((state.selection + 1) % 4, SHOW),
        b"text-prev" => (0, TEXT_PREV),
        b"text-next" => (0, TEXT_NEXT),
        b"theme-prev" => (1, THEME_PREV),
        b"theme-next" => (1, THEME_NEXT),
        b"left" if state.selection == 0 => (0, TEXT_PREV),
        b"left" if state.selection == 1 => (1, THEME_PREV),
        b"left" => return SHOW,
        b"open" | b"right" if state.selection == 0 => (0, TEXT_NEXT),
        b"open" | b"right" if state.selection == 1 => (1, THEME_NEXT),
        _ => return UNKNOWN,
    };
    state.selection = row;
    action
}

fn power_command(state: &mut CoreState, line: &[u8]) -> u32 {
    let (row, action) = match line {
        b"up" => ((state.selection + 2) % 3, SHOW),
        b"down" => ((state.selection + 1) % 3, SHOW),
        b"saver-toggle" => (0, SAVER_TOGGLE),
        b"sensors-toggle" => (1, SENSORS_TOGGLE),
        b"open" | b"left" | b"right" if state.selection == 0 => (0, SAVER_TOGGLE),
        b"open" | b"left" | b"right" if state.selection == 1 => (1, SENSORS_TOGGLE),
        _ => return UNKNOWN,
    };
    state.selection = row;
    action
}

#[no_mangle]
pub extern "C" fn tasc_identity() -> u32 {
    1
}

#[no_mangle]
pub extern "C" fn tasc_enabled(supported: u32, ready: u32, allowed: u32) -> u32 {
    supported & ready & allowed
}

#[no_mangle]
pub extern "C" fn tasc_missing(enabled: u32, required: u32) -> u32 {
    required & !enabled
}

#[no_mangle]
pub extern "C" fn tasc_power(flags: u32, battery: u32) -> u32 {
    const MANUAL: u32 = 1;
    const BLOCK_SENSORS: u32 = 2;
    const SLEEPING: u32 = 4;
    const CHARGING: u32 = 8;
    const SAVING: u32 = 16;
    const SENSORS_BLOCKED: u32 = 32;
    let mut policy = flags & 15;
    if flags & (MANUAL | SLEEPING) != 0 || (battery <= 10 && flags & CHARGING == 0) {
        policy |= SAVING;
    }
    if policy & (BLOCK_SENSORS | SAVING) != 0 {
        policy |= SENSORS_BLOCKED;
    }
    policy
}

/// # Safety
/// The driver owns disjoint buffers for the duration of this call. State must
/// have been booted before commands or readback. Input has len readable bytes
/// (no buffer needed for zero or u32::MAX). Edits need 513 writable draft
/// bytes. Pass the unchanged draft back after WRITE, including on I/O failure.
#[no_mangle]
pub unsafe extern "C" fn tasc_step(
    event: u32,
    state: *mut CoreState,
    input: *const u8,
    len: u32,
    draft: *mut u8,
) -> u32 {
    if state.is_null() || event > READBACK {
        return ERROR;
    }
    let limit = if event == COMMAND {
        b"note set ".len() + MAX * 2
    } else {
        MAX
    };
    let input: Option<&[u8]> = if len == 0 {
        Some(&[])
    } else if input.is_null() || len as usize > limit {
        None
    } else {
        Some(unsafe { slice::from_raw_parts(input, len as usize) })
    };
    if event == BOOT {
        // Every bit pattern is valid in this byte-only structure.
        unsafe { ptr::write_bytes(state, 0, 1) };
    }
    let state = unsafe { &mut *state };
    match event {
        BOOT => {
            state.page = HOME;
            if let Some(text) = input.filter(|text| valid(text)) {
                state.note[..text.len()].copy_from_slice(text);
                state.storage = 1;
            }
            SHOW
        }
        COMMAND => {
            let Some(line) = input else { return ERROR };
            if state.page == SLEEP || (!line.starts_with(b"write ") && !line.starts_with(b"note "))
            {
                return command(state, line);
            }
            if state.storage != 1 || draft.is_null() {
                return ERROR;
            }
            // Zero the draft before an edit to terminate it and prevent
            // trailing bytes from previous writes leaking into a new one.
            unsafe { ptr::write_bytes(draft, 0, MAX + 1) };
            let draft = unsafe { &mut *draft.cast::<Note>() };
            let Some(len) = edit(line, draft) else {
                return ERROR;
            };
            if state.note[..=len] != draft[..=len] {
                return WRITE;
            }
            state.page = NOTES;
            SAVED
        }
        READBACK => {
            if let (1, Some(text), Some(draft)) = (state.storage, input, unsafe {
                draft.cast::<Note>().as_ref()
            }) {
                if valid(text) && draft[text.len()] == 0 && draft[..text.len()] == *text {
                    state.note.copy_from_slice(draft);
                    state.page = NOTES;
                    return SAVED;
                }
            }
            // A failed commit leaves the actual contents of flash uncertain.
            state.storage = 0;
            ERROR
        }
        _ => ERROR,
    }
}

#[cfg(test)]
mod tests;
