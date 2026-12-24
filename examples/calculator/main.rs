// SPDX-License-Identifier: MPL-2.0
#![no_std]
mod ui;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

// Fixed point, six decimal places. Split products at the divisor so even
// the largest representable operands never overflow a 64-bit intermediate.
const SCALE: i64 = 1_000_000;
const LIMIT: i64 = 100_000_000 * SCALE - 1;

fn product(a: i64, b: i64, divisor: i64) -> i64 {
    let (x, y) = (a.abs(), b.abs());
    let high = x / divisor;
    if high != 0 && y > LIMIT / high {
        return LIMIT + 1;
    }
    let low = x % divisor;
    let n = high * y + low * (y / divisor) + (low * (y % divisor) + divisor / 2) / divisor;
    if (a < 0) != (b < 0) {
        -n
    } else {
        n
    }
}

fn quotient(a: i64, b: i64) -> i64 {
    let (x, y) = (a.abs(), b.abs());
    let (mut n, mut r) = (x / y, x % y);
    if n > LIMIT / SCALE {
        return LIMIT + 1;
    }
    for _ in 0..6 {
        r *= 10;
        n = n * 10 + r / y;
        r %= y;
    }
    n += i64::from(2 * r >= y);
    if (a < 0) != (b < 0) {
        -n
    } else {
        n
    }
}

#[derive(PartialEq)]
enum Mode {
    Editing,
    Waiting,
    Result,
    Error,
}

struct Calculator {
    left: i64,
    op: u8,
    mode: Mode,
    // Preserve unfinished entries such as "-0." and "1.20".
    value: [u8; 17],
    caption: [u8; 21],
}

impl Calculator {
    const fn new() -> Self {
        let mut value = [0; 17];
        value[0] = b'0';
        Self {
            left: 0,
            op: 0,
            mode: Mode::Editing,
            value,
            caption: [0; 21],
        }
    }

    fn len(&self) -> usize {
        self.value.iter().position(|&b| b == 0).unwrap_or(16)
    }

    fn number(&self) -> i64 {
        let mut number = 0;
        let mut factor = SCALE;
        let mut fraction = false;
        for &c in &self.value {
            match c {
                0 => break,
                b'.' => fraction = true,
                b'-' => (),
                _ => {
                    number = number * 10 + i64::from(c - b'0');
                    if fraction {
                        factor /= 10;
                    }
                }
            }
        }
        if self.value[0] == b'-' {
            -number * factor
        } else {
            number * factor
        }
    }

    fn display(&mut self, n: i64) {
        self.value.fill(0);
        let mut pos = 0;
        if n < 0 {
            self.value[pos] = b'-';
            pos += 1;
        }
        let n = n.abs();
        let mut power = SCALE;
        while power * 10 <= n {
            power *= 10;
        }
        loop {
            self.value[pos] = b'0' + (n / power % 10) as u8;
            pos += 1;
            if power <= SCALE && n % power == 0 {
                break;
            }
            if power == SCALE {
                self.value[pos] = b'.';
                pos += 1;
            }
            power /= 10;
        }
    }

    fn fail(&mut self, reason: &[u8]) {
        *self = Self::new();
        self.mode = Mode::Error;
        self.value[..5].copy_from_slice(b"Error");
        self.caption[..reason.len()].copy_from_slice(reason);
    }

    fn enter(&mut self, key: u8) {
        if self.mode != Mode::Editing {
            self.display(0);
            self.mode = Mode::Editing;
            if self.op == 0 {
                self.caption.fill(0);
            }
        }
        let n = self.len();
        let start = usize::from(self.value[0] == b'-');
        if let Some(dot) = self.value.iter().position(|&b| b == b'.') {
            if key == b'.' || n - dot > 6 {
                return;
            }
        } else if key != b'.' {
            if self.value[start] == b'0' {
                self.value[start] = key;
                return;
            }
            if n - start == 8 {
                self.fail(b"Out of range");
                return;
            }
        }
        self.value[n] = key;
    }

    fn press(&mut self, key: u8, history: &mut History) {
        if key == b'C' || self.mode == Mode::Error {
            *self = Self::new();
            if !matches!(key, b'0'..=b'9' | b'.' | b'~') {
                return;
            }
        }
        match key {
            b'0'..=b'9' | b'.' => self.enter(key),
            b'B' | b'~' => {
                if self.mode == Mode::Waiting {
                    if key == b'B' {
                        self.op = 0;
                        self.mode = Mode::Result;
                        self.caption.fill(0);
                        return;
                    }
                    self.display(0);
                }
                self.mode = Mode::Editing;
                if self.op == 0 {
                    self.caption.fill(0);
                }
                let n = self.len();
                if key == b'B' {
                    self.value[n - 1] = 0;
                    if n == 1 || (n == 2 && self.value[0] == b'-') {
                        self.display(0);
                    }
                } else if self.value[0] == b'-' {
                    self.value.copy_within(1..=n, 0);
                } else {
                    self.value.copy_within(0..n, 1);
                    self.value[0] = b'-';
                }
            }
            b'%' => {
                let x = self.number();
                let n = if matches!(self.op, b'+' | b'-') {
                    product(self.left, x, SCALE * 100)
                } else {
                    quotient(x, 100 * SCALE)
                };
                if n.abs() > LIMIT {
                    return self.fail(b"Out of range");
                }
                if self.op == 0 {
                    history.push(b'%', x, 0, n);
                }
                self.display(n);
                self.mode = Mode::Result;
            }
            b'+' | b'-' | b'*' | b'/' | b'=' => {
                let rhs = self.number();
                let result = if self.mode == Mode::Waiting && key != b'=' {
                    self.left
                } else {
                    match self.op {
                        b'+' => self.left + rhs,
                        b'-' => self.left - rhs,
                        b'*' => product(self.left, rhs, SCALE),
                        b'/' if rhs == 0 => return self.fail(b"Division by zero"),
                        b'/' => quotient(self.left, rhs),
                        _ => rhs,
                    }
                };
                if result.abs() > LIMIT {
                    return self.fail(b"Out of range");
                }
                if self.op != 0 && (self.mode != Mode::Waiting || key == b'=') {
                    history.push(self.op, self.left, rhs, result);
                }
                self.caption.fill(0);
                self.display(result);
                if key == b'=' {
                    self.mode = Mode::Result;
                    self.op = 0;
                    self.caption[..6].copy_from_slice(b"Result");
                } else {
                    self.left = result;
                    self.op = key;
                    self.mode = Mode::Waiting;
                    let n = self.len();
                    self.caption[..n].copy_from_slice(&self.value[..n]);
                    self.caption[n] = b' ';
                    self.caption[n + 1] = key;
                }
            }
            _ => (),
        }
    }
}

// Ten newest-first records. Each holds an operator and three signed
// little-endian millionths. A zero operator marks unused space.
struct History([u8; 512]);

impl History {
    fn push(&mut self, op: u8, left: i64, right: i64, result: i64) {
        ui::SqliteHistoryRow {
            col_operator: op,
            col_lhs: left,
            col_rhs: right,
            col_result: result,
        }
        .prepend(&mut self.0);
        let mut stats = ui::SqliteStatsRow::read(&self.0, 0).unwrap_or_default();
        stats.col_completed = stats.col_completed.saturating_add(1);
        stats.write(&mut self.0, 0);
    }

    fn get(&self, index: usize) -> Result<Option<Calculator>, ()> {
        let Some(position) = ui::query_operations(0, (index - 1) as u32)? else {
            return Ok(None);
        };
        let row = ui::SqliteHistoryRow::read(&self.0, position).ok_or(())?;
        let op = row.col_operator;
        if !matches!(op, b'+' | b'-' | b'*' | b'/' | b'%')
            || [row.col_lhs, row.col_rhs, row.col_result]
                .iter()
                .any(|v| !(-LIMIT..=LIMIT).contains(v))
        {
            return Ok(None);
        }
        let mut view = Calculator::new();
        view.display(row.col_lhs);
        let mut left = view.len();
        view.caption[..left].copy_from_slice(&view.value[..left]);
        if op == b'%' {
            view.caption[left] = op;
        } else {
            view.display(row.col_rhs);
            let mut right = view.len();
            // The one-line caption is 20 columns. Signal shortened operands
            // explicitly and always render the full result in the main field.
            if left + right > 17 {
                if left > 8 {
                    left = 8;
                    view.caption[7] = b'>';
                    view.caption[left..].fill(0);
                }
                if right > 9 {
                    right = 9;
                    view.value[8] = b'>';
                }
            }
            view.caption[left..left + 3].copy_from_slice(&[b' ', op, b' ']);
            view.caption[left + 3..left + 3 + right].copy_from_slice(&view.value[..right]);
        }
        view.display(row.col_result);
        Ok(Some(view))
    }
}

// Parse the entire clipboard before mutating a pending calculation.
fn decimal(bytes: &[u8; 32]) -> Option<i64> {
    let end = bytes.iter().position(|&b| b == 0)?;
    if bytes[end..].iter().any(|&b| b != 0) {
        return None;
    }
    let sign = usize::from(matches!(bytes[0], b'+' | b'-'));
    let (mut value, mut scale) = (0i64, SCALE);
    let mut dot = false;
    let mut digits = 0;
    for &b in &bytes[sign..end] {
        match b {
            b'.' | b',' if !dot => dot = true,
            b'0'..=b'9' => {
                if dot {
                    scale /= 10;
                    if scale == 0 {
                        return None;
                    }
                } else if digits == 8 {
                    return None;
                }
                value = value * 10 + i64::from(b - b'0');
                digits += 1;
            }
            _ => return None,
        }
    }
    (digits != 0).then_some(if bytes[0] == b'-' {
        -value * scale
    } else {
        value * scale
    })
}

struct Session {
    live: Calculator,
    preview: Calculator,
    cursor: usize,
    history_error: bool,
    history: History,
    clipboard: [u8; 32],
}

impl Session {
    fn visible(&self) -> &Calculator {
        if self.cursor == 0 {
            &self.live
        } else {
            &self.preview
        }
    }

    fn replace(&mut self, value: i64) {
        self.cursor = 0;
        if self.live.op == 0 {
            self.live = Calculator::new();
        }
        self.live.display(value);
        self.live.mode = Mode::Editing;
    }

    fn event(&mut self, event: u32, key: u32) {
        self.history_error = false;
        match event {
            0 => {
                self.cursor = 0;
                self.live = Calculator::new();
            }
            7 if key <= 127 => {
                self.cursor = 0;
                self.live.press(key as u8, &mut self.history);
            }
            8 | 9 => {
                let index = if event == 8 {
                    self.cursor + 1
                } else {
                    self.cursor.saturating_sub(1)
                };
                if index == 0 {
                    self.cursor = 0;
                } else {
                    match self.history.get(index) {
                        Ok(Some(view)) => {
                            self.preview = view;
                            self.cursor = index;
                        }
                        Ok(None) if index == 1 => {
                            self.preview = Calculator::new();
                            self.preview.caption[..10].copy_from_slice(b"No history");
                            self.cursor = 1;
                        }
                        Ok(None) => (),
                        Err(()) => self.history_error = true,
                    }
                }
            }
            10 if self.cursor != 0 => match self.history.get(self.cursor) {
                Ok(Some(view)) => self.replace(view.number()),
                Ok(None) => (),
                Err(()) => self.history_error = true,
            },
            11 => {
                self.cursor = 0;
                self.history.0.fill(0);
            }
            12 => {
                self.clipboard.fill(0);
                if self.visible().mode != Mode::Error {
                    let value = self.visible().value;
                    self.clipboard[..value.len()].copy_from_slice(&value);
                }
            }
            13 => {
                if let Some(value) = decimal(&self.clipboard) {
                    self.replace(value);
                }
            }
            _ => (),
        }
    }
}

// The synchronous ABI gives the host access to just these two buffers.
static mut SESSION: Session = Session {
    live: Calculator::new(),
    preview: Calculator::new(),
    cursor: 0,
    history_error: false,
    history: History([0; 512]),
    clipboard: [0; 32],
};

#[no_mangle]
pub extern "C" fn tasc_data() -> u32 {
    unsafe { core::ptr::addr_of!(SESSION.history.0) as u32 }
}

#[no_mangle]
pub extern "C" fn tasc_clipboard() -> u32 {
    unsafe { core::ptr::addr_of!(SESSION.clipboard) as u32 }
}

#[no_mangle]
pub extern "C" fn tasc_event(event: u32, key: u32, _: u32) -> u32 {
    let session = unsafe { &mut *core::ptr::addr_of_mut!(SESSION) };
    session.event(event, key);
    0
}

#[no_mangle]
pub extern "C" fn tasc_view(_: u32, field: u32) -> u32 {
    let session = unsafe { &*core::ptr::addr_of!(SESSION) };
    match field {
        3 => session.visible().value.as_ptr() as u32,
        4 if session.history_error => b"History unavailable\0".as_ptr() as u32,
        4 => session.visible().caption.as_ptr() as u32,
        _ => 0,
    }
}
