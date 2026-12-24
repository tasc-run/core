// SPDX-License-Identifier: MPL-2.0
#![cfg_attr(not(test), no_std)]
#![deny(unsafe_op_in_unsafe_fn)]

use core::{slice, str};

const MAX: usize = 512;

#[cfg(not(test))]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    extern "C" {
        fn abort() -> !;
    }
    // ESP-IDF provides abort(). Never unwind through C.
    unsafe { abort() }
}

/// # Safety
/// Caller provides a readable buffer of len bytes, or null when len is zero.
#[no_mangle]
pub unsafe extern "C" fn notes_valid(text: *const u8, len: u32) -> i32 {
    if len == 0 {
        return 1;
    }
    if text.is_null() || len as usize > MAX {
        return 0;
    }
    let bytes = unsafe { slice::from_raw_parts(text, len as usize) };
    let Ok(value) = str::from_utf8(bytes) else {
        return 0;
    };
    value.chars().all(|c| c == '\n' || !c.is_control()) as i32
}

fn digit(c: u8) -> Option<u8> {
    match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        b'A'..=b'F' => Some(c - b'A' + 10),
        _ => None,
    }
}

/// # Safety
/// Caller provides len readable hex bytes and 513 writable, nonoverlapping
/// output bytes. Discard output on failure. Validate UTF-8 separately.
#[no_mangle]
pub unsafe extern "C" fn notes_decode(hex: *const u8, len: u32, out: *mut u8) -> i32 {
    let count = len as usize;
    if count == 0 || count > 2 * MAX || count % 2 != 0 || hex.is_null() || out.is_null() {
        return 0;
    }
    let bytes = unsafe { slice::from_raw_parts(hex, count) };
    for (i, pair) in bytes.chunks_exact(2).enumerate() {
        let (Some(high), Some(low)) = (digit(pair[0]), digit(pair[1])) else {
            return 0;
        };
        let value = high * 16 + low;
        if value == 0 {
            return 0;
        }
        unsafe { out.add(i).write(value) };
    }
    unsafe { out.add(count / 2).write(0) };
    1
}
