// SPDX-License-Identifier: MPL-2.0
#![no_std]
mod ui;
use ui::SqliteItemsRow as Row;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Browse,
    New,
    Edit,
    Delete,
    Reset,
}

struct Pack {
    rows: [u8; 512],
    clip: [u8; 32],
    caption: [u8; 21],
    value: [u8; 17],
    selected: usize,
    count: usize,
    checked: usize,
    mode: Mode,
}

static mut PACK: Pack = Pack {
    rows: [0; 512],
    clip: [0; 32],
    caption: [0; 21],
    value: [0; 17],
    selected: 0,
    count: 0,
    checked: 0,
    mode: Mode::Browse,
};

fn length(data: &[u8]) -> usize {
    data.iter().position(|&b| b == 0).unwrap_or(data.len())
}

fn digits(n: usize) -> [u8; 2] {
    [b'0' + (n / 10) as u8, b'0' + (n % 10) as u8]
}

impl Pack {
    fn label(&mut self, text: &[u8]) {
        self.caption.fill(0);
        self.caption[..text.len()].copy_from_slice(text);
    }

    fn load(&mut self) {
        self.selected = 0;
        self.count = 0;
        self.checked = 0;
        while let Some(row) = Row::read(&self.rows, self.count) {
            self.count += 1;
            self.checked += row.col_packed as usize;
        }
        self.browse();
    }

    fn browse(&mut self) {
        self.mode = Mode::Browse;
        self.value.fill(0);
        if self.count == 0 {
            self.label(b"Empty list / New");
            self.value[0] = b'_';
            return;
        }
        let row = Row::read(&self.rows, self.selected).unwrap();
        self.value[..8].copy_from_slice(&row.col_n0.to_le_bytes());
        self.value[8..16].copy_from_slice(&row.col_n1.to_le_bytes());
        self.label(b"00 [ ] 00/00 packed");
        self.caption[..2].copy_from_slice(&digits(self.selected + 1));
        if row.col_packed != 0 {
            self.caption[4] = b'x';
        }
        self.caption[7..9].copy_from_slice(&digits(self.checked));
        self.caption[10..12].copy_from_slice(&digits(self.count));
    }

    fn editing(&self) -> bool {
        matches!(self.mode, Mode::New | Mode::Edit)
    }

    fn append(&mut self) {
        let n = length(&self.value);
        let size = length(&self.clip);
        if n + size > 16 {
            self.label(b"Item / max 16");
        } else if self.clip[..size].iter().any(|b| !(32..=126).contains(b)) {
            self.label(b"Item / ASCII");
        } else {
            self.value[n..n + size].copy_from_slice(&self.clip[..size]);
            self.label(b"Item / OK save");
        }
    }

    fn save(&mut self) {
        let name = &self.value[..length(&self.value)];
        let Some(first) = name.iter().position(|&b| b != b' ') else {
            self.label(b"Item / required");
            return;
        };
        let end = name.iter().rposition(|&b| b != b' ').unwrap() + 1;
        let mut bytes = [0; 16];
        bytes[..end - first].copy_from_slice(&name[first..end]);
        let packed = if self.mode == Mode::New {
            self.selected = self.count;
            self.count += 1;
            0
        } else {
            Row::read(&self.rows, self.selected).unwrap().col_packed
        };
        Row {
            col_n0: i64::from_le_bytes(bytes[..8].try_into().unwrap()),
            col_n1: i64::from_le_bytes(bytes[8..].try_into().unwrap()),
            col_packed: packed,
        }
        .write(&mut self.rows, self.selected);
        self.browse();
    }

    fn confirm(&mut self) {
        if self.mode == Mode::Delete {
            self.checked -= Row::read(&self.rows, self.selected).unwrap().col_packed as usize;
            self.count -= 1;
            for i in self.selected..self.count {
                Row::read(&self.rows, i + 1)
                    .unwrap()
                    .write(&mut self.rows, i);
            }
            Row::default().write(&mut self.rows, self.count);
            self.selected = self.selected.min(self.count.saturating_sub(1));
        } else {
            for i in 0..self.count {
                let mut row = Row::read(&self.rows, i).unwrap();
                row.col_packed = 0;
                row.write(&mut self.rows, i);
            }
            self.checked = 0;
        }
        self.browse();
    }

    fn key(&mut self, key: u8) {
        if key == b'X' {
            return self.browse();
        }
        if self.editing() {
            match key {
                b'B' => {
                    let n = length(&self.value);
                    self.value[n.saturating_sub(1)] = 0;
                    self.label(b"Item / OK save");
                }
                b'K' => self.save(),
                _ => {}
            }
            return;
        }
        if self.mode != Mode::Browse {
            if key == b'K' {
                self.confirm();
            }
            return;
        }
        match key {
            b'N' if self.count == 16 => return self.label(b"List full / 16"),
            b'N' => {
                self.mode = Mode::New;
                self.value.fill(0);
                return self.label(b"Item / OK save");
            }
            _ if self.count == 0 => return,
            b'E' => {
                self.mode = Mode::Edit;
                return self.label(b"Item / OK save");
            }
            b'D' => {
                self.mode = Mode::Delete;
                return self.label(b"Delete? OK / Esc");
            }
            b'R' => {
                self.mode = Mode::Reset;
                return self.label(b"Uncheck all? OK/Esc");
            }
            b'<' => self.selected = (self.selected + self.count - 1) % self.count,
            b'>' => self.selected = (self.selected + 1) % self.count,
            b'T' => {
                let mut row = Row::read(&self.rows, self.selected).unwrap();
                row.col_packed ^= 1;
                if row.col_packed == 1 {
                    self.checked += 1;
                } else {
                    self.checked -= 1;
                }
                row.write(&mut self.rows, self.selected);
            }
            _ => {}
        }
        self.browse();
    }
}

static EMPTY: [u8; 2] = *b"_\0";

#[no_mangle]
pub extern "C" fn tasc_data() -> u32 {
    unsafe { core::ptr::addr_of!(PACK.rows) as u32 }
}
#[no_mangle]
pub extern "C" fn tasc_clipboard() -> u32 {
    unsafe { core::ptr::addr_of!(PACK.clip) as u32 }
}

#[no_mangle]
pub extern "C" fn tasc_event(event: u32, key: u32, _: u32) -> u32 {
    let list = unsafe { &mut *core::ptr::addr_of_mut!(PACK) };
    match event {
        0 => list.load(),
        7 => list.key(key as u8),
        12 if list.mode == Mode::Browse && list.count != 0 => {
            list.clip[..17].copy_from_slice(&list.value)
        }
        13 if list.editing() => list.append(),
        _ => {}
    }
    0
}

#[no_mangle]
pub extern "C" fn tasc_view(_: u32, field: u32) -> u32 {
    unsafe {
        match field {
            3 if PACK.value[0] == 0 => EMPTY.as_ptr() as u32,
            3 => core::ptr::addr_of!(PACK.value) as u32,
            4 => core::ptr::addr_of!(PACK.caption) as u32,
            _ => 0,
        }
    }
}
