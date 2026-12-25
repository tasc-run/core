// SPDX-License-Identifier: MPL-2.0
#![no_std]
mod ui;
use ui::SqlitePeopleRow as Row;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

const PER_PAGE: usize = 16;
const SLOTS: usize = PER_PAGE * ui::DB_PAGES as usize;
type Text = [u8; 16];

fn text(buf: &[u8]) -> &[u8] {
    &buf[..buf.iter().position(|&b| b == 0).unwrap_or(buf.len())]
}

#[derive(Clone, Copy)]
struct Person {
    name: Text,
    phone: Text,
}

const EMPTY: Person = Person {
    name: [0; 16],
    phone: [0; 16],
};
static mut ROWS: [u8; 512] = [0; 512];
static mut CLIP: [u8; 32] = [0; 32];

fn unpack(a: i64, b: i64) -> Text {
    let mut field = [0; 16];
    field[..8].copy_from_slice(&a.to_le_bytes());
    field[8..].copy_from_slice(&b.to_le_bytes());
    field
}

impl Person {
    fn read(pos: usize) -> Option<Self> {
        // Never hold a reference to the shared window over a page change.
        let row = Row::read(unsafe { &*core::ptr::addr_of!(ROWS) }, pos % PER_PAGE)?;
        Some(Person {
            name: unpack(row.col_n0, row.col_n1),
            phone: unpack(row.col_p0, row.col_p1),
        })
    }

    fn write(self, pos: usize) -> bool {
        let half = |s: &[u8]| i64::from_le_bytes(s.try_into().unwrap());
        ui::db_page((pos / PER_PAGE) as u32)
            && Row {
                col_n0: half(&self.name[..8]),
                col_n1: half(&self.name[8..]),
                col_p0: half(&self.phone[..8]),
                col_p1: half(&self.phone[8..]),
            }
            .write(
                unsafe { &mut *core::ptr::addr_of_mut!(ROWS) },
                pos % PER_PAGE,
            )
    }
}

// The packed name always starts with a nonzero byte. Inspect this flag before
// decoding a row, so an empty directory fits the event instruction budget.
fn available() -> Result<Option<usize>, ()> {
    for page in 0..ui::DB_PAGES {
        if !ui::db_page(page) {
            return Err(());
        }
        let rows = unsafe { &*core::ptr::addr_of!(ROWS) };
        for slot in 0..PER_PAGE {
            if rows[slot * 32] == 0 {
                return Ok(Some(page as usize * PER_PAGE + slot));
            }
        }
    }
    Ok(None)
}

#[derive(Clone, Copy)]
struct Scan {
    pos: usize,
    remaining: usize,
    backwards: bool,
}

// Shift-And does one bounded pass per field, even for repeated characters.
// The high bit of the last matching prefix signals a substring match.
struct Pattern {
    masks: [u16; 128],
    end: u16,
}

impl Pattern {
    fn new(needle: &[u8]) -> Self {
        let mut masks = [0; 128];
        for (i, &c) in needle.iter().enumerate() {
            masks[c.to_ascii_lowercase() as usize] |= 1 << i;
            masks[c.to_ascii_uppercase() as usize] |= 1 << i;
        }
        Self {
            masks,
            end: if needle.is_empty() {
                0
            } else {
                1 << (needle.len() - 1)
            },
        }
    }

    fn matches(&self, field: &[u8]) -> bool {
        let mut bits = 0u16;
        for &c in field {
            if c == 0 {
                break;
            }
            bits = ((bits << 1) | 1) & self.masks[(c & 127) as usize];
            if bits & self.end != 0 {
                return true;
            }
        }
        false
    }
}

#[derive(PartialEq, Clone, Copy)]
enum Mode {
    Browse,
    Name,
    Phone,
    Find,
    Delete,
}

struct Directory {
    scan: Option<Scan>,
    mode: Mode,
    selected: Option<(usize, Person)>,
    filter: Text,
    query: Text,
    draft: Person,
    editing: bool,
    caption: [u8; 21],
    value: [u8; 17],
}

impl Directory {
    fn show(&mut self, caption: &[u8], value: &[u8]) {
        self.caption[..caption.len()].copy_from_slice(caption);
        self.caption[caption.len()] = 0;
        self.value[..value.len()].copy_from_slice(value);
        self.value[value.len()] = 0;
    }

    fn browse(&mut self) {
        self.mode = Mode::Browse;
        if let Some((pos, p)) = self.selected {
            let mut label = [0; 20];
            label[0] = if self.filter[0] == 0 { b'#' } else { b'*' };
            label[1] = b'0' + (pos + 1) as u8 / 10;
            label[2] = b'0' + (pos + 1) as u8 % 10;
            label[3] = b' ';
            label[4..].copy_from_slice(&p.name);
            self.show(text(&label), text(&p.phone));
        } else {
            self.show(b"No contacts", b"New to start");
        }
    }

    fn field(&mut self) -> &mut Text {
        match self.mode {
            Mode::Name => &mut self.draft.name,
            Mode::Phone => &mut self.draft.phone,
            _ => &mut self.query,
        }
    }

    fn prompt(&mut self, error: &[u8]) {
        let field = *self.field();
        let label: &[u8] = if !error.is_empty() {
            error
        } else {
            match self.mode {
                Mode::Name => b"Name / OK next",
                Mode::Phone => b"Phone / OK save",
                _ => b"Find / OK search",
            }
        };
        self.show(label, if field[0] == 0 { b"_" } else { text(&field) });
    }

    fn append(&mut self, bytes: &[u8]) {
        let len = text(self.field()).len();
        if bytes.len() + len > 16 {
            return self.prompt(match self.mode {
                Mode::Name => b"Name / max 16",
                Mode::Phone => b"Phone / max 16",
                _ => b"Find / max 16",
            });
        }
        if self.mode == Mode::Phone
            && !bytes
                .iter()
                .enumerate()
                .all(|(i, b)| b.is_ascii_digit() || (len + i == 0 && *b == b'+'))
        {
            return self.prompt(b"Phone invalid");
        }
        self.field()[len..len + bytes.len()].copy_from_slice(bytes);
        self.prompt(b"");
    }

    fn lookup(&mut self, start: usize, backwards: bool) -> Result<(), ()> {
        self.scan = Some(Scan {
            pos: start,
            remaining: SLOTS,
            backwards,
        });
        self.resume()
    }

    fn resume(&mut self) -> Result<(), ()> {
        let Some(mut scan) = self.scan.take() else {
            return Ok(());
        };
        let query = if self.mode == Mode::Find {
            self.query
        } else {
            self.filter
        };
        let pattern = Pattern::new(text(&query));
        let mut page = ui::db_current_page() as usize;
        let mut loads = 0;
        let mut checked = 0;
        while scan.remaining != 0 {
            let pos = scan.pos;
            if checked == 4 || (pos / PER_PAGE != page && loads == 4) {
                self.scan = Some(scan);
                self.show(b"Searching / OK", b"Continue");
                return Ok(());
            }
            if pos / PER_PAGE != page {
                page = pos / PER_PAGE;
                if !ui::db_page(page as u32) {
                    return Err(());
                }
                loads += 1;
            }
            scan.pos = (pos + if scan.backwards { SLOTS - 1 } else { 1 }) % SLOTS;
            scan.remaining -= 1;
            let rows = unsafe { &*core::ptr::addr_of!(ROWS) };
            let offset = pos % PER_PAGE * 32;
            if rows[offset] == 0 {
                continue;
            }
            if pattern.end != 0 {
                checked += 1;
                if !pattern.matches(&rows[offset..offset + 16])
                    && !pattern.matches(&rows[offset + 16..offset + 32])
                {
                    continue;
                }
            }
            let p = Person::read(pos).ok_or(())?;
            self.selected = Some((pos, p));
            self.filter = query;
            self.browse();
            return Ok(());
        }
        if self.mode == Mode::Find {
            self.prompt(b"Find / no matches");
        } else {
            self.selected = None;
            self.browse();
        }
        Ok(())
    }

    fn confirm(&mut self) -> Result<(), ()> {
        match self.mode {
            Mode::Name => {
                let name = text(&self.draft.name).trim_ascii();
                if name.is_empty() || name == b"_" {
                    self.prompt(b"Name required");
                    return Ok(());
                }
                let mut clean = [0; 16];
                clean[..name.len()].copy_from_slice(name);
                self.draft.name = clean;
                self.mode = Mode::Phone;
                self.prompt(b"");
            }
            Mode::Phone => {
                let phone = text(&self.draft.phone);
                if phone.is_empty() || phone == b"+" {
                    self.prompt(b"Phone required");
                    return Ok(());
                }
                let target = if self.editing {
                    self.selected.map(|(pos, _)| pos)
                } else {
                    available()?
                };
                if let Some(pos) = target {
                    if !self.draft.write(pos) {
                        return Err(());
                    }
                    self.selected = Some((pos, self.draft));
                    self.filter.fill(0);
                    self.browse();
                } else {
                    self.mode = Mode::Browse;
                    self.show(b"Directory full", b"64 contacts");
                }
            }
            Mode::Find => self.lookup(0, false)?,
            Mode::Delete => {
                if let Some((pos, _)) = self.selected {
                    if !EMPTY.write(pos) {
                        return Err(());
                    }
                    self.selected = None;
                    self.filter.fill(0);
                    self.mode = Mode::Browse;
                    self.show(b"Removed", b"Next > or New");
                }
            }
            _ => (),
        }
        Ok(())
    }

    fn key(&mut self, key: u8) -> Result<(), ()> {
        if key == b'X' {
            self.scan = None;
            self.filter.fill(0);
            self.browse();
        } else if self.scan.is_some() {
            if key == b'K' {
                self.resume()?;
            }
        } else if key == b'K' {
            self.confirm()?;
        } else if self.mode == Mode::Browse {
            match key {
                b'<' | b'>' => {
                    let back = key == b'<';
                    let start = match self.selected {
                        Some((n, _)) => (n + if back { SLOTS - 1 } else { 1 }) % SLOTS,
                        None => {
                            if back {
                                SLOTS - 1
                            } else {
                                0
                            }
                        }
                    };
                    self.lookup(start, back)?;
                }
                b'N' | b'E' => {
                    self.editing = key == b'E';
                    self.draft = if self.editing {
                        let Some((_, p)) = self.selected else {
                            return Ok(());
                        };
                        p
                    } else {
                        EMPTY
                    };
                    self.mode = Mode::Name;
                    self.prompt(b"");
                }
                b'F' => {
                    self.mode = Mode::Find;
                    self.query.fill(0);
                    self.prompt(b"");
                }
                b'D' => {
                    if let Some((_, person)) = self.selected {
                        self.mode = Mode::Delete;
                        self.show(b"Delete? OK / Esc", text(&person.name));
                    }
                }
                _ => (),
            }
        } else if key == b'B' && self.mode != Mode::Delete {
            let field = self.field();
            if let Some(last) = text(field).len().checked_sub(1) {
                field[last] = 0;
            }
            self.prompt(b"");
        }
        Ok(())
    }
}

static mut BOOK: Directory = Directory {
    scan: None,
    mode: Mode::Browse,
    selected: None,
    filter: [0; 16],
    query: [0; 16],
    draft: EMPTY,
    editing: false,
    caption: [0; 21],
    value: [0; 17],
};

#[no_mangle]
pub extern "C" fn tasc_data() -> u32 {
    core::ptr::addr_of!(ROWS) as u32
}
#[no_mangle]
pub extern "C" fn tasc_clipboard() -> u32 {
    core::ptr::addr_of!(CLIP) as u32
}

#[no_mangle]
pub extern "C" fn tasc_event(event: u32, key: u32, _: u32) -> u32 {
    // Events run synchronously. Text and drafts are separate from SQLite's window.
    let book = unsafe { &mut *core::ptr::addr_of_mut!(BOOK) };
    let clip = unsafe { &mut *core::ptr::addr_of_mut!(CLIP) };
    let result = match event {
        0 => book.lookup(0, false),
        7 => book.key(key as u8),
        9 => book.resume(),
        12 if book.scan.is_none() && book.mode == Mode::Browse => {
            if let Some((_, p)) = book.selected {
                clip[..16].copy_from_slice(&p.phone);
            }
            Ok(())
        }
        13 if book.scan.is_none() && matches!(book.mode, Mode::Find | Mode::Name | Mode::Phone) => {
            book.append(text(clip));
            Ok(())
        }
        _ => Ok(()),
    };
    if result.is_err() {
        book.mode = Mode::Browse;
        book.show(b"Enable saving", b"Try again");
    }
    0
}

#[no_mangle]
pub extern "C" fn tasc_view(_: u32, field: u32) -> u32 {
    unsafe {
        match field {
            3 => core::ptr::addr_of!(BOOK.value) as u32,
            4 => core::ptr::addr_of!(BOOK.caption) as u32,
            _ => 0,
        }
    }
}
