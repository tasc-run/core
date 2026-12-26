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
const CALENDAR: u8 = 10;
const CLOCK: u8 = 11;
const FINDER: u8 = 12;
const MENU: [u8; 6] = [STATUS, ABOUT, NOTES, SETTINGS, TIMER, CALENDAR];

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

fn enter_notes(state: &mut CoreState) {
    state.page = NOTES;
    if state.selection >= MENU.len() as u8 {
        state.selection = NOTES - STATUS;
    }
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
        b"back" if matches!(state.page, DEVICE | POWER | CLOCK | FINDER) => {
            state.selection = match state.page {
                DEVICE => 2,
                POWER => 3,
                FINDER => 6,
                _ => 4,
            };
            state.page = SETTINGS;
            return SHOW;
        }
        b"home" | b"back" => {
            if matches!(state.page, SETTINGS | DEVICE | POWER | CLOCK | FINDER) {
                state.selection = SETTINGS - STATUS;
            } else if state.page == TIMER {
                state.selection = TIMER - STATUS;
            } else if state.page == CALENDAR {
                state.selection = MENU.len() as u8 - 1;
            }
            HOME
        }
        b"splash" => SPLASH,
        b"status" => STATUS,
        b"notes" => NOTES,
        b"settings" => SETTINGS,
        b"timer" => TIMER,
        b"calendar" => CALENDAR,
        b"clock" => CLOCK,
        b"finder" => FINDER,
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
        b"open" | b"right" if state.page == SETTINGS && state.selection == 4 => CLOCK,
        b"open" | b"right" if state.page == SETTINGS && state.selection == 5 => CALENDAR,
        b"open" | b"right" if state.page == SETTINGS && state.selection == 6 => FINDER,
        _ if state.page == SETTINGS => return settings_command(state, line),
        b"up" | b"down" | b"left" | b"right" if state.page == FINDER => {
            state.selection ^= 1;
            return SHOW;
        }
        b"open" if state.page == FINDER => return SHOW,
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
    if matches!(
        state.page,
        SETTINGS | DEVICE | POWER | SLEEP | CLOCK | FINDER
    ) || state.selection >= MENU.len() as u8
    {
        state.selection = 0;
    }
    SHOW
}

fn settings_command(state: &mut CoreState, line: &[u8]) -> u32 {
    let (row, action) = match line {
        b"up" => ((state.selection + 6) % 7, SHOW),
        b"down" => ((state.selection + 1) % 7, SHOW),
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

// Find mesh policy. Adapters supply local consent, session and replay checks.
// Only direct reception lets a witness report its own approximate position.
#[no_mangle]
pub extern "C" fn tasc_find_route(flags: u32, age: u32, hops: u32) -> u32 {
    const CONSENT: u32 = 1;
    const BLOCKED: u32 = 2;
    const ORIGIN: u32 = 4;
    const WITNESS: u32 = 8;
    const RELAY: u32 = 16;
    const GATEWAY: u32 = 32;
    const OWNER: u32 = 64;
    const FRESH: u32 = 128;
    const ONLINE: u32 = 256;
    const DUPLICATE: u32 = 512;
    const FULL: u32 = 1024;
    const SESSION: u32 = 2048;
    if flags & !0xfff != 0
        || flags & (CONSENT | SESSION) != (CONSENT | SESSION)
        || flags & (BLOCKED | DUPLICATE) != 0
        || age >= 900
        || hops > 2
    {
        return 0;
    }
    match flags & (ORIGIN | WITNESS | RELAY | GATEWAY | OWNER) {
        ORIGIN if age == 0 && hops == 0 => {
            if flags & FRESH != 0 {
                1
            } else {
                2
            }
        }
        WITNESS if hops == 0 && flags & FRESH != 0 => 3,
        RELAY if hops < 2 => 4,
        GATEWAY if flags & ONLINE != 0 => 6,
        GATEWAY if flags & FULL == 0 => 5,
        OWNER => 7,
        _ => 0, // Missing or multiple roles, or no allowed action.
    }
}

// Only simulation has two numbered phones. The adapter owns elapsed time
// and dispatches expiry, but neither a phone nor a timeout can grant consent.
#[no_mangle]
pub extern "C" fn tasc_find(state: u32, event: u32, phone: u32) -> u32 {
    const RING: u32 = 64;
    const FOUND: u32 = 128;
    let phase = state & 15;
    let owner = (state >> 4) & 3;
    let flags = state >> 6;
    let valid = match phase {
        0 | 1 => owner == 0 && flags == 0,
        2 | 4 | 6 => (1..=2).contains(&owner) && flags == 0,
        3 => (1..=2).contains(&owner) && matches!(flags, 0 | 2 | 3),
        5 => (1..=2).contains(&owner) && flags <= 1,
        _ => false,
    };
    if !valid || phone > 2 {
        return u32::MAX;
    }
    let bound = owner << 4;
    if phone != 0 {
        return match event {
            2 if phase == 1 => (phone << 4) | 2, // Request
            8 if phone == owner && matches!(phase, 4 | 5) => bound | 3,
            9 if phone == owner && phase == 3 => bound | 4,
            10 if phone == owner && phase == 3 => state | FOUND,
            11 if state & RING == 0
                && ((phone == owner && state & FOUND != 0) || (phone != owner && phase == 5)) =>
            {
                state | RING
            }
            _ => u32::MAX,
        };
    }
    match event {
        1 if phase == 0 => 1,                  // Open the pairing window
        3 if phase == 2 => bound | 3,          // Approve
        4 | 13 if matches!(phase, 1 | 2) => 0, // Cancel or expire
        5 if (3..=5).contains(&phase) => bound | 6,
        6 if phase == 6 => bound | 3,
        7 if phase >= 3 => 0, // Forget
        12 if state & RING != 0 => state & !RING,
        13 if phase == 4 => bound | 5, // Safety alert
        14 => {
            if phase < 3 {
                0
            } else {
                bound | 6
            }
        }
        15 if phase == 3 => bound | 3, // Forget scan and stop ringing
        _ => u32::MAX,
    }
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
            enter_notes(state);
            SAVED
        }
        READBACK => {
            if let (1, Some(text), Some(draft)) = (state.storage, input, unsafe {
                draft.cast::<Note>().as_ref()
            }) {
                if valid(text) && draft[text.len()] == 0 && draft[..text.len()] == *text {
                    state.note.copy_from_slice(draft);
                    enter_notes(state);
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

// Every fourth year in 2000..2099 is leap, including 2000.
// 1 January 2000 is day 10,957 of the Unix epoch.
fn minute(stamp: &[u8]) -> u32 {
    for (i, &c) in stamp.iter().enumerate() {
        let valid = match i {
            0 => c == b'2',
            1 => c == b'0',
            4 | 7 => c == b'-',
            10 => c == b' ',
            13 => c == b':',
            _ => c.is_ascii_digit(),
        };
        if !valid {
            return 0;
        }
    }
    let pair = |i: usize| u32::from(stamp[i] - b'0') * 10 + u32::from(stamp[i + 1] - b'0');
    let (year, month, day, hour, minute) = (pair(2), pair(5), pair(8), pair(11), pair(14));
    if !(1..=12).contains(&month) || day == 0 || hour > 23 || minute > 59 {
        return 0;
    }
    let months = months_in(year);
    let index = month as usize - 1;
    if day > months[index] {
        return 0;
    }
    let days = start_day(year) + months[..index].iter().sum::<u32>() + day - 1;
    days * 1440 + hour * 60 + minute
}

/// # Safety
/// A non-null stamp points to 16 readable bytes in YYYY-MM-DD HH:MM form.
#[no_mangle]
pub unsafe extern "C" fn tasc_minute(stamp: *const u8) -> u32 {
    if stamp.is_null() {
        return 0;
    }
    minute(unsafe { slice::from_raw_parts(stamp, 16) })
}

fn start_day(year: u32) -> u32 {
    10957 + year * 365 + (year + 3) / 4
}

fn months_in(year: u32) -> [u32; 12] {
    [
        31,
        if year % 4 == 0 { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ]
}

fn utc_year(utc: u32) -> Option<u32> {
    let day = utc / 1440;
    if !(start_day(0)..start_day(100)).contains(&day) {
        return None;
    }
    // Within this century ignoring leap days overestimates by at most one.
    let year = (day - start_day(0)) / 365;
    Some(if day < start_day(year) {
        year - 1
    } else {
        year
    })
}

/// # Safety
/// A non-null out buffer must have room for 16 bytes, without a terminator.
#[no_mangle]
pub unsafe extern "C" fn tasc_stamp(utc: u32, out: *mut u8) -> u32 {
    let Some(year) = utc_year(utc) else {
        return 0;
    };
    if out.is_null() {
        return 0;
    }
    let mut day = utc / 1440 - start_day(year);
    let mut month = 1;
    for length in months_in(year) {
        if day < length {
            break;
        }
        day -= length;
        month += 1;
    }
    let stamp = unsafe { &mut *out.cast::<[u8; 16]>() };
    *stamp = *b"2000-00-00 00:00";
    for (i, pair) in [
        (2, year),
        (5, month),
        (8, day + 1),
        (11, utc / 60 % 24),
        (14, utc % 60),
    ] {
        stamp[i] = b'0' + (pair / 10) as u8;
        stamp[i + 1] = b'0' + (pair % 10) as u8;
    }
    1
}

// A shared, immutable table. See docs/time-zones.md for layout and limits.
const ZONES: &[u8] = include_bytes!("../tinygo/zones.bin");

fn zone_word(pos: usize) -> u32 {
    u32::from_le_bytes(ZONES[pos..pos + 4].try_into().unwrap())
}

#[no_mangle]
pub extern "C" fn tasc_zone(lat: i32, lon: i32, utc: u32) -> i32 {
    let Some(year) = utc_year(utc) else {
        return 1440;
    };
    if lat.unsigned_abs() > 90000000 || lon.unsigned_abs() > 180000000 {
        return 1440;
    }
    let block = year / 20;
    let minute = utc - start_day(block * 20) * 1440;
    let count = u16::from_le_bytes([ZONES[0], ZONES[1]]) as usize;
    let mut offset = 1440;
    for i in 0..count {
        let pos = 2 + i * 18;
        let y = zone_word(pos) as i32;
        if y > lat + 250000 {
            break;
        }
        if y < lat - 250000 || lon.abs_diff(zone_word(pos + 4) as i32) > 250000 {
            continue;
        }
        // The first sample covers minute zero. Find the last sample <= minute.
        let ptr = pos + 8 + 2 * block as usize;
        let start = u16::from_le_bytes([ZONES[ptr], ZONES[ptr + 1]]) as usize;
        let (mut lo, mut hi) = (0, ZONES[start] as usize);
        while lo + 1 < hi {
            let mid = (lo + hi) / 2;
            if zone_word(start + 1 + 4 * mid) >> 8 <= minute {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let next = (i32::from(ZONES[start + 1 + 4 * lo]) - 64) * 15;
        if offset != 1440 && offset != next {
            return 1440;
        }
        offset = next;
    }
    offset
}

type Appointment = [u8; 32];
const BAD_AGENDA: u32 = 20;

fn appointment_time(record: &Appointment) -> Result<u32, u32> {
    let time = minute(&record[..16]);
    if time == 0 {
        return Err(17);
    }
    let mut padding = false;
    let mut named = false;
    for &byte in &record[16..30] {
        if byte == 0 {
            padding = true;
        } else if padding || !(32..=126).contains(&byte) {
            return Err(18);
        } else if byte != b' ' {
            named = true;
        }
    }
    if !named {
        return Err(18);
    }
    if !matches!(record[30], 0 | 10 | 60 | 255) {
        return Err(BAD_AGENDA);
    }
    Ok(time)
}

/// # Safety
/// Records is a caller-owned 512-byte writable store. For upsert, entry is
/// a disjoint 32-byte appointment. Other operations ignore the entry pointer.
#[no_mangle]
pub unsafe extern "C" fn tasc_agenda(
    op: u32,
    records: *mut u8,
    slot: u32,
    entry: *const u8,
    now: u32,
) -> u32 {
    if records.is_null() || slot > 16 || op > 6 {
        return BAD_AGENDA;
    }
    let rows = unsafe { &mut *records.cast::<[Appointment; 16]>() };
    let mut times = [0; 16];
    let mut available = 0;
    let mut alarm = 0;
    let mut earliest = u32::MAX;
    // Validate the entire store before applying even a single-byte change.
    for (i, row) in rows.iter().enumerate() {
        if row.iter().all(|&b| b == 0) {
            if available == 0 {
                available = i as u32 + 1;
            }
            continue;
        }
        let Ok(at) = appointment_time(row) else {
            return BAD_AGENDA;
        };
        if row[31] > 1 {
            return BAD_AGENDA;
        }
        times[i] = at;
        if op == 6 && row[31] == 0 && row[30] != 255 {
            let due = at - u32::from(row[30]);
            if due <= now && due < earliest {
                earliest = due;
                alarm = i as u32 + 1;
            }
        }
    }
    if op == 0 {
        return 0;
    }
    if op == 6 {
        return alarm;
    }
    if slot != 0 && times[slot as usize - 1] == 0 {
        return BAD_AGENDA;
    }
    match op {
        1 => {
            if entry.is_null() {
                return BAD_AGENDA;
            }
            let candidate = unsafe { &*entry.cast::<Appointment>() };
            let at = match appointment_time(candidate) {
                Ok(at) => at,
                Err(code) => return code,
            };
            let target = if slot != 0 { slot } else { available };
            if target == 0 {
                return 19;
            }
            let index = target as usize - 1;
            let row = &mut rows[index];
            if times[index] != at || row[30] != candidate[30] {
                row[31] = 0;
            }
            row[..31].copy_from_slice(&candidate[..31]);
            target
        }
        2 | 3 if slot != 0 => {
            let row = &mut rows[slot as usize - 1];
            if op == 2 {
                row.fill(0);
            } else {
                row[31] = 1;
            }
            slot
        }
        4 | 5 => {
            // The low four bits break ties by slot. Unsigned subtraction
            // orders candidates in a ring, with slot zero outside the dates.
            let origin = if slot == 0 {
                0
            } else {
                times[slot as usize - 1] * 16 + slot - 1
            };
            let mut selected = slot;
            let mut best = u32::MAX;
            for (i, at) in times.into_iter().enumerate() {
                if at == 0 {
                    continue;
                }
                let key = at * 16 + i as u32;
                let distance = if op == 4 {
                    key.wrapping_sub(origin)
                } else {
                    origin.wrapping_sub(key)
                };
                if distance != 0 && distance <= best {
                    selected = i as u32 + 1;
                    best = distance;
                }
            }
            selected
        }
        _ => BAD_AGENDA,
    }
}

#[cfg(test)]
mod tests;
