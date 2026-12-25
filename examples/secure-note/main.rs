// SPDX-License-Identifier: MPL-2.0
#![no_std]
mod ui;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

const EMPTY: u32 = 0;
const STAGED: u32 = 1;
const PRESENT: u32 = 2;
const FAILED: u32 = 3;

#[no_mangle]
pub extern "C" fn tasc_event(event: u32, key: u32, state: u32) -> u32 {
    if !ui::storage_status() { return FAILED; }
    if event != 0 && event != 7 { return state; }
    let mut value = [0u8; 123];
    match key as u8 {
        b'S' => {
            for (i, byte) in value.iter_mut().enumerate() {
                *byte = (key + 17 * i as u32) as u8;
            }
            if ui::secret_set(3, &value) { STAGED } else { FAILED }
        }
        b'C' => if ui::secret_clear(3) { EMPTY } else { FAILED },
        _ => match ui::secret_get(3, &mut value) {
            None => EMPTY,
            Some(123) if value.iter().enumerate().all(|(i, v)| *v == (83 + 17 * i) as u8) => PRESENT,
            _ => FAILED,
        },
    }
}

#[no_mangle]
pub extern "C" fn tasc_view(state: u32, field: u32) -> u32 {
    let label: &[u8] = match (field, state) {
        (4, _) if ui::storage_status() => b"Protected\0",
        (4, _) => b"Unavailable\0",
        (3, EMPTY) => b"Empty\0",
        (3, STAGED) => b"Staged\0",
        (3, PRESENT) => b"Present\0",
        (3, _) => b"Failed\0",
        _ => return 0,
    };
    label.as_ptr() as u32
}
