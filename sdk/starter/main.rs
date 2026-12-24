// SPDX-License-Identifier: MPL-2.0
#![no_std]
mod ui;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

#[no_mangle]
pub extern "C" fn tasc_event(event: u32, key: u32, state: u32) -> u32 {
    let count = state.min(999);
    if event != 7 { return count; }
    match key as u8 {
        b'+' => (count + 1).min(999),
        b'-' => count.saturating_sub(1),
        b'C' => 0,
        _ => count,
    }
}

// Read immediately by the host. One instance handles one event at a time.
static mut DIGITS: [u8; 4] = [0; 4];

#[no_mangle]
pub extern "C" fn tasc_view(state: u32, field: u32) -> u32 {
    if field == 4 { return b"Count\0".as_ptr() as u32; }
    if field != 3 { return 0; }
    let digits = unsafe { &mut *core::ptr::addr_of_mut!(DIGITS) };
    for (index, divisor) in [100, 10, 1].iter().enumerate() {
        digits[index] = b'0' + (state / divisor % 10) as u8;
    }
    digits.as_ptr() as u32
}
