// SPDX-License-Identifier: MPL-2.0
#![no_std]
mod ui;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

#[link(wasm_import_module = "tasc")]
extern "C" {
    fn device(service: i32, field: i32, value: i32) -> i32;
}

fn gps(field: i32) -> i32 {
    unsafe { device(1, field, 0) }
}

static mut LONGITUDE: bool = false;
static mut CAPTION: [u8; 21] = [0; 21];
static mut VALUE: [u8; 17] = [0; 17];

fn coordinate(value: &mut [u8; 17], point: i32) {
    // At most three whole digits. Keep all six decimal places, including zeros.
    let mut magnitude = point.unsigned_abs();
    let mut at = usize::from(point < 0);
    if point < 0 {
        value[0] = b'-';
    }
    let mut place = 100_000_000;
    while place > 1_000_000 && place > magnitude {
        place /= 10;
    }
    while place != 0 {
        if place == 100_000 {
            value[at] = b'.';
            at += 1;
        }
        value[at] = b'0' + (magnitude / place) as u8;
        magnitude %= place;
        at += 1;
        place /= 10;
    }
}

fn display(lon: bool, value: &mut [u8; 17]) -> Result<&'static [u8], &'static [u8]> {
    match gps(0) {
        0 => return Err(b"GPS off"),
        1 => return Err(b"Searching"),
        2 => (),
        3 => return Err(b"Stale fix"),
        4 => return Err(b"GPS blocked"),
        _ => return Err(b"Invalid fix"),
    }
    let caption: &[u8] = match (gps(3), lon) {
        (1, false) => b"Simulated latitude",
        (1, true) => b"Simulated longitude",
        (2, false) => b"Receiver latitude",
        (2, true) => b"Receiver longitude",
        _ => return Err(b"Invalid fix"),
    };
    let lat = gps(1);
    let lng = gps(2);
    if lat.unsigned_abs() > 90_000_000 || lng.unsigned_abs() > 180_000_000 || gps(0) != 2 {
        return Err(b"Invalid fix");
    }
    coordinate(value, if lon { lng } else { lat });
    Ok(caption)
}

#[no_mangle]
pub extern "C" fn tasc_event(kind: u32, key: u32, _: u32) -> u32 {
    // Only the selected axis survives a refresh, never a previous fix.
    unsafe {
        match (kind, key as u8) {
            (0, _) | (7, b'L') => LONGITUDE = false,
            (7, b'O') => LONGITUDE = true,
            _ => (),
        }
        let mut value = [0; 17];
        let caption = match display(LONGITUDE, &mut value) {
            Ok(label) => label,
            Err(error) => {
                value[..error.len()].copy_from_slice(error);
                b"Location"
            }
        };
        let mut label = [0; 21];
        label[..caption.len()].copy_from_slice(caption);
        CAPTION = label;
        VALUE = value;
    }
    0
}

#[no_mangle]
pub extern "C" fn tasc_view(_: u32, field: u32) -> u32 {
    match field {
        3 => core::ptr::addr_of!(VALUE) as u32,
        4 => core::ptr::addr_of!(CAPTION) as u32,
        _ => 0,
    }
}
