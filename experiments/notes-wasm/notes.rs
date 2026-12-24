// SPDX-License-Identifier: MPL-2.0
#![no_std]

use core::{ptr, slice, str};

const MAX: i32 = 512;
static mut NOTE: [u8; MAX as usize] = [0; MAX as usize];

#[link(wasm_import_module = "tasc")]
extern "C" {
    fn note_read(ptr: *mut u8, cap: i32) -> i32;
    fn note_write(ptr: *const u8, len: i32) -> i32;
}

#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

#[no_mangle]
pub extern "C" fn buffer() -> *mut u8 {
    ptr::addr_of_mut!(NOTE).cast::<u8>()
}

#[no_mangle]
pub extern "C" fn save(len: i32) -> i32 {
    if !(0..=MAX).contains(&len) {
        return -1;
    }
    let ptr = buffer();
    // Single-threaded Wasm. Drop the borrow before handing control to the host.
    let bytes = unsafe { slice::from_raw_parts(ptr, len as usize) };
    let Ok(value) = str::from_utf8(bytes) else {
        return -1;
    };
    if value.chars().any(|c| c != '\n' && c.is_control()) {
        return -1;
    }
    let count = unsafe { note_write(ptr, len) };
    if count == len {
        count
    } else {
        -1
    }
}

#[no_mangle]
pub extern "C" fn load() -> i32 {
    let count = unsafe { note_read(buffer(), MAX) };
    if (0..=MAX).contains(&count) {
        count
    } else {
        -1
    }
}
