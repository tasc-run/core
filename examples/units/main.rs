// SPDX-License-Identifier: MPL-2.0
#![no_std]
mod ui;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

// Values are thousandths. Each pair represents y = (x * n + offset) / d.
// Even for a US gallon and the largest input the product fits signed i64.
struct Pair {
    from: &'static [u8],
    to: &'static [u8],
    n: i64,
    d: i64,
    offset: i64,
}
const PAIRS: [Pair; 5] = [
    Pair {
        from: b"km",
        to: b"mi",
        n: 1_000_000,
        d: 1_609_344,
        offset: 0,
    },
    Pair {
        from: b"kg",
        to: b"lb",
        n: 100_000_000,
        d: 45_359_237,
        offset: 0,
    },
    Pair {
        from: b"C",
        to: b"F",
        n: 9,
        d: 5,
        offset: 160_000,
    },
    Pair {
        from: b"L",
        to: b"gal",
        n: 1_000_000_000,
        d: 3_785_411_784,
        offset: 0,
    },
    Pair {
        from: b"m",
        to: b"ft",
        n: 10_000,
        d: 3_048,
        offset: 0,
    },
];

#[derive(Clone, Copy)]
struct Input {
    digits: i64,
    fraction: i8, // -1 when the user has not typed a decimal point
    negative: bool,
}
const ZERO: Input = Input {
    digits: 0,
    fraction: -1,
    negative: false,
};

impl Input {
    fn push(&mut self, c: u8) -> bool {
        if matches!(c, b'.' | b',') && self.fraction < 0 {
            self.fraction = 0;
            return true;
        }
        if !c.is_ascii_digit()
            || self.fraction == 3
            || (self.fraction < 0 && self.digits >= 100_000)
        {
            return false;
        }
        self.digits = self.digits * 10 + (c - b'0') as i64;
        if self.fraction >= 0 {
            self.fraction += 1;
        }
        true
    }

    fn erase(&mut self) {
        if self.fraction != 0 {
            self.digits /= 10;
        }
        if self.fraction >= 0 {
            self.fraction -= 1;
        } else if self.digits == 0 {
            self.negative = false;
        }
    }

    fn parse(bytes: &[u8]) -> Option<Input> {
        let mut next = ZERO;
        let mut count = 0;
        for (i, &c) in bytes.iter().enumerate() {
            if c == 0 {
                break;
            }
            if i == 0 && matches!(c, b'+' | b'-') {
                next.negative = c == b'-';
                continue;
            }
            if !next.push(c) {
                return None;
            }
            if c.is_ascii_digit() {
                count += 1;
            }
        }
        (count > 0).then_some(next)
    }

    fn scaled(self) -> i64 {
        let factor = match self.fraction {
            1 => 100,
            2 => 10,
            3 => 1,
            _ => 1000,
        };
        self.digits * if self.negative { -factor } else { factor }
    }
}

fn number(out: &mut [u8], negative: bool, mut digits: i64, fraction: i8) -> usize {
    let mut reversed = [0; 14];
    let mut len = 0;
    loop {
        if fraction == len as i8 {
            reversed[len] = b'.';
            len += 1;
        }
        reversed[len] = b'0' + (digits % 10) as u8;
        len += 1;
        digits /= 10;
        if digits == 0 && len as i8 > fraction {
            break;
        }
    }
    if negative {
        reversed[len] = b'-';
        len += 1;
    }
    for i in 0..len {
        out[i] = reversed[len - 1 - i];
    }
    len
}

#[derive(Clone, Copy)]
struct Converter {
    input: Input,
    pair: usize,
    reverse: bool,
    error: &'static [u8],
}

const INITIAL: Converter = Converter {
    input: ZERO,
    pair: 0,
    reverse: false,
    error: b"",
};
static mut APP: Converter = INITIAL;
static mut CAPTION: [u8; 21] = [0; 21];
static mut VALUE: [u8; 17] = [0; 17];
static mut CLIP: [u8; 32] = [0; 32];

#[no_mangle]
pub extern "C" fn tasc_clipboard() -> u32 {
    core::ptr::addr_of!(CLIP) as u32
}

#[no_mangle]
pub extern "C" fn tasc_event(event: u32, key: u32, _: u32) -> u32 {
    let mut app = unsafe { APP };
    if event == 0 {
        app = INITIAL;
    }
    if event == 7 {
        let c = key as u8;
        app.error = b"";
        match c {
            b'C' => app.input = ZERO,
            b'B' => app.input.erase(),
            b'~' => app.input.negative = !app.input.negative,
            b'S' => app.reverse = !app.reverse,
            b'0'..=b'9' | b'.' => {
                if !app.input.push(c) {
                    app.error = b"Invalid input";
                }
            }
            _ => {
                if let Some(i) = b"KWTLM".iter().position(|&x| x == c) {
                    app.pair = i;
                    app.reverse = false;
                }
            }
        }
    }
    if event == 13 {
        if let Some(input) = Input::parse(&unsafe { CLIP }) {
            app.input = input;
            app.error = b"";
        } else {
            app.error = b"Invalid input";
        }
    }
    let p = &PAIRS[app.pair];
    let x = app.input.scaled();
    let (from, to, top, bottom) = if app.reverse {
        (p.to, p.from, x * p.d - p.offset, p.n)
    } else {
        (p.from, p.to, x * p.n + p.offset, p.d)
    };
    let mut caption = [0; 21];
    let mut at = number(
        &mut caption,
        app.input.negative,
        app.input.digits,
        app.input.fraction,
    );
    for part in [b" " as &[u8], from, b" > ", to] {
        caption[at..at + part.len()].copy_from_slice(part);
        at += part.len();
    }
    // Round exactly once, with ties away from zero. Do not display -0.
    let mut result = (top.abs() + bottom / 2) / bottom;
    let mut fraction = 3;
    while fraction > 0 && result % 10 == 0 {
        result /= 10;
        fraction -= 1;
    }
    let mut value = [0; 17];
    let mut clip = [0; 32];
    if app.error.is_empty() {
        let len = number(
            &mut value,
            top < 0 && result > 0,
            result,
            if fraction == 0 { -1 } else { fraction },
        );
        if event == 12 {
            clip[..len].copy_from_slice(&value[..len]);
        }
        value[len] = b' ';
        value[len + 1..len + 1 + to.len()].copy_from_slice(to);
    } else {
        value[..app.error.len()].copy_from_slice(app.error);
    }
    unsafe {
        APP = app;
        CAPTION = caption;
        VALUE = value;
        CLIP = clip;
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
