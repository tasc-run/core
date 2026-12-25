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

#[derive(Clone, Copy, PartialEq)]
struct Position {
    source: i32,
    lat: i32,
    lon: i32,
}
const EMPTY: Position = Position {
    source: 0,
    lat: 0,
    lon: 0,
};
static mut ARMED: Position = EMPTY;
static mut NETWORK: i32 = 2;
static mut CAPTION: [u8; 21] = [0; 21];
static mut VALUE: [u8; 17] = [0; 17];

fn number(out: &mut [u8], value: i32) -> usize {
    let v = value.unsigned_abs();
    let mut at = 0;
    if value < 0 {
        out[at] = b'-';
        at += 1;
    }
    if v >= 100_000_000 {
        out[at] = b'0' + (v / 100_000_000) as u8;
        at += 1;
    }
    if v >= 10_000_000 {
        out[at] = b'0' + (v / 10_000_000 % 10) as u8;
        at += 1;
    }
    out[at] = b'0' + (v / 1_000_000 % 10) as u8;
    out[at + 1] = b'.';
    let mut tail = v % 1_000_000;
    for digit in out[at + 2..at + 8].iter_mut().rev() {
        *digit = b'0' + (tail % 10) as u8;
        tail /= 10;
    }
    at + 8
}
fn read(s: i32, f: i32) -> i32 {
    unsafe { device(s, f, 0) }
}
fn locate() -> Result<Position, &'static [u8]> {
    match read(1, 0) {
        1 => return Err(b"No fix"),
        3 => return Err(b"Fix expired"),
        4 => return Err(b"GPS blocked"),
        2 => (),
        _ => return Err(b"GPS off"),
    }
    let p = Position {
        source: read(1, 3),
        lat: read(1, 1),
        lon: read(1, 2),
    };
    if !(1..=2).contains(&p.source)
        || p.lat.unsigned_abs() > 90_000_000
        || p.lon.unsigned_abs() > 180_000_000
        || read(1, 0) != 2
    {
        return Err(b"Invalid fix");
    }
    Ok(p)
}

#[inline(never)]
fn queue(net: i32, p: Position) -> &'static [u8] {
    let mut text = [0; 48];
    let prefix: &[u8] = if p.source == 1 { b"TEST SOS " } else { b"SOS " };
    text[..prefix.len()].copy_from_slice(prefix);
    let mut at = prefix.len();
    at += number(&mut text[at..], p.lat);
    text[at] = b' ';
    at += 1;
    at += number(&mut text[at..], p.lon);
    for b in &text[..at] {
        if unsafe { device(net, 32, *b as i32) } != 1 {
            return b"Not sent";
        }
    }
    if unsafe { device(net, 33, at as i32) } == 1 {
        b"Queued"
    } else {
        b"Not sent"
    }
}

fn show(caption: &[u8], value: &[u8]) {
    let mut c = [0; 21];
    let mut v = [0; 17];
    c[..caption.len()].copy_from_slice(caption);
    v[..value.len()].copy_from_slice(value);
    unsafe {
        CAPTION = c;
        VALUE = v;
    }
}

#[inline(never)]
fn review(p: Position) {
    // At most ten signed latitude characters follow the ten-byte prefix.
    let mut lat = [0; 17];
    let mut lon = [0; 17];
    let len = number(&mut lat, p.lat);
    number(&mut lon, p.lon);
    let mut caption = [0; 21];
    let hint = if p.source == 1 {
        b"TEST SOS? "
    } else {
        b"Send SOS? "
    };
    caption[..10].copy_from_slice(hint);
    caption[10..10 + len].copy_from_slice(&lat[..len]);
    unsafe {
        ARMED = p;
        VALUE = lon;
        CAPTION = caption;
    }
}

fn action(key: u8) {
    // Every key consumes the previous confirmation, including a failed send.
    let old = unsafe { core::ptr::replace(core::ptr::addr_of_mut!(ARMED), EMPTY) };
    let net = unsafe {
        match key {
            0 | b'M' => NETWORK = 2,
            b'C' => NETWORK = 3,
            _ => (),
        }
        NETWORK
    };
    let radio = read(net, 0);
    let title: &[u8] = match (net, radio) {
        (2, 1) => b"TEST Meshtastic",
        (3, 1) => b"TEST MeshCore",
        (2, _) => b"Meshtastic CH0",
        _ => b"MeshCore CH0",
    };
    if key == b'X' {
        return show(title, b"Cancelled");
    }
    if key == b'R' {
        return show(
            title,
            match read(net, 19) {
                1 => b"Queued",
                2 => b"To radio only",
                3 if radio == 1 => b"Virtual peer",
                4 => b"Failed",
                _ => b"No TX status",
            },
        );
    }
    let p = match locate() {
        Ok(p) => p,
        Err(msg) => return show(title, msg),
    };
    if key == b'L' || key == b'O' {
        let mut v = [0; 17];
        number(&mut v, if key == b'L' { p.lat } else { p.lon });
        return show(
            match (key, p.source) {
                (b'L', 1) => b"TEST latitude",
                (b'O', 1) => b"TEST longitude",
                (b'L', _) => b"GPS latitude",
                _ => b"GPS longitude",
            },
            &v,
        );
    }
    if radio == 4 {
        return show(title, b"Radio blocked");
    }
    if radio != p.source {
        return show(title, b"No matching link");
    }
    if key == b'K' {
        return review(p);
    }
    if key == b'S' {
        return show(
            title,
            match old {
                reviewed if reviewed == p => queue(net, p),
                reviewed if reviewed.source != 0 => b"Fix changed",
                _ => b"Arm first",
            },
        );
    }
    show(title, b"Arm to review");
}

#[no_mangle]
pub extern "C" fn tasc_event(kind: u32, key: u32, _: u32) -> u32 {
    action(if kind == 7 { key as u8 } else { 0 });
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
