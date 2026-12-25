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
enum Mode {
    Inbox,
    Draft,
    Review,
}

struct Mesh {
    network: i32,
    mode: Mode,
    reviewed: i32,
    seq: i32,
    part: usize,
    caption: [u8; 21],
    value: [u8; 17],
    clip: [u8; 32],
}

static mut APP: Mesh = Mesh {
    network: 2,
    mode: Mode::Inbox,
    reviewed: 0,
    seq: 0,
    part: 0,
    caption: [0; 21],
    value: [0; 17],
    clip: [0; 32],
};

fn length(data: &[u8]) -> usize {
    data.iter().position(|&b| b == 0).unwrap_or(data.len())
}

impl Mesh {
    fn read(&self, field: i32) -> i32 {
        unsafe { device(self.network, field, 0) }
    }

    fn label(&mut self, text: &[u8]) {
        self.caption.fill(0);
        self.caption[..text.len()].copy_from_slice(text);
        if self.network == 3 && self.caption[1] == b' ' {
            self.caption[0] = b'C';
        }
    }

    fn inbox(&mut self, next: bool) {
        self.mode = Mode::Inbox;
        self.value.fill(0);
        let status = self.read(0);
        let seq = self.read(17);
        if !matches!(status, 1 | 2) || seq <= 0 {
            self.seq = 0;
            self.label(match status {
                1 => b"M / Sim / Inbox",
                2 => b"M / Radio / Inbox",
                4 => b"M / Blocked / Inbox",
                _ => b"M / Off / Inbox",
            });
            self.value[..11].copy_from_slice(b"No messages");
            return;
        }
        let mut message = [0; 48];
        let mut size = 0;
        for i in 0..48 {
            let b = unsafe { device(self.network, 1 + (i % 16) as i32, (i / 16 * 16) as i32) };
            if b == 0 {
                break;
            }
            if !(32..=126).contains(&b) {
                break;
            }
            message[i] = b as u8;
            size += 1;
        }
        if size == 0 || self.read(17) != seq {
            self.seq = 0;
            self.label(b"M / Refresh RX");
            return;
        }
        let parts = (size + 15) / 16;
        self.part = if next && seq == self.seq {
            (self.part + 1) % parts
        } else {
            0
        };
        self.seq = seq;
        let start = self.part * 16;
        let end = (start + 16).min(size);
        self.value[..end - start].copy_from_slice(&message[start..end]);
        let text: &[u8] = if status == 1 {
            b"M / Sim / RX 1/1"
        } else {
            b"M / Radio / RX 1/1"
        };
        self.label(text);
        self.caption[text.len() - 3] = b'1' + self.part as u8;
        self.caption[text.len() - 1] = b'0' + parts as u8;
    }

    fn edit(&mut self, label: &[u8]) {
        self.mode = Mode::Draft;
        self.label(label);
    }

    fn paste(&mut self) {
        let n = length(&self.value);
        let size = length(&self.clip);
        if n + size > 16 {
            self.label(b"Msg / max 16");
        } else if self.clip[..size].iter().any(|b| !(32..=126).contains(b)) {
            self.label(b"Msg / ASCII");
        } else {
            self.value[n..n + size].copy_from_slice(&self.clip[..size]);
            self.label(b"Msg / OK review");
        }
    }

    fn review(&mut self) {
        if self.value.iter().all(|&b| b == 0 || b == 32) {
            return self.label(b"Msg / required");
        }
        self.reviewed = self.read(0);
        if !matches!(self.reviewed, 1 | 2) {
            return self.label(b"Msg / offline");
        }
        self.mode = Mode::Review;
        self.label(b"M / Send? S or Esc");
    }

    fn send(&mut self) {
        if self.read(0) != self.reviewed {
            return self.edit(b"Msg / mode changed");
        }
        let size = length(&self.value);
        for i in 0..size {
            if unsafe { device(self.network, 32, self.value[i] as i32) } != 1 {
                return self.edit(b"Msg / TX error");
            }
        }
        match unsafe { device(self.network, 33, size as i32) } {
            1 => {
                self.mode = Mode::Inbox;
                self.seq = 0;
                self.label(b"M / Queued");
            }
            0 => self.edit(b"Msg / offline"),
            _ => self.edit(b"Msg / TX busy"),
        }
    }

    fn key(&mut self, k: u8) {
        match self.mode {
            Mode::Draft => match k {
                b'B' => {
                    let n = length(&self.value);
                    self.value[n.saturating_sub(1)] = 0;
                    self.label(b"Msg / OK review");
                }
                b'K' => self.review(),
                b'X' => self.inbox(false),
                _ => {}
            },
            Mode::Review => match k {
                b'S' => self.send(),
                b'X' => self.edit(b"Msg / OK review"),
                _ => {}
            },
            Mode::Inbox => match k {
                b'M' | b'C' => {
                    self.network = if k == b'M' { 2 } else { 3 };
                    self.inbox(false);
                }
                b'R' | b'X' => self.inbox(k == b'R'),
                b'N' => {
                    self.value.fill(0);
                    self.edit(b"Msg / OK review");
                }
                b'S' => {
                    self.value.fill(0);
                    self.seq = 0;
                    self.label(match self.read(18) {
                        1 => b"M / Queued",
                        2 => b"M / To radio",
                        3 => b"M / Virtual peer",
                        4 => b"M / TX failed",
                        _ => b"M / No TX",
                    });
                }
                _ => {}
            },
        }
    }
}

static EMPTY: [u8; 2] = *b"_\0";

#[no_mangle]
pub extern "C" fn tasc_clipboard() -> u32 {
    unsafe { core::ptr::addr_of!(APP.clip) as u32 }
}

#[no_mangle]
pub extern "C" fn tasc_event(event: u32, key: u32, _: u32) -> u32 {
    let app = unsafe { &mut *core::ptr::addr_of_mut!(APP) };
    match event {
        0 => app.inbox(false),
        7 => app.key(key as u8),
        12 if app.mode == Mode::Inbox && app.seq != 0 => app.clip[..17].copy_from_slice(&app.value),
        13 if app.mode == Mode::Draft => app.paste(),
        _ => {}
    }
    0
}

#[no_mangle]
pub extern "C" fn tasc_view(_: u32, field: u32) -> u32 {
    unsafe {
        match field {
            3 if APP.value[0] == 0 => EMPTY.as_ptr() as u32,
            3 => core::ptr::addr_of!(APP.value) as u32,
            4 => core::ptr::addr_of!(APP.caption) as u32,
            _ => 0,
        }
    }
}
