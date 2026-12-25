// SPDX-License-Identifier: MPL-2.0
// Shared source. SERVICE_KIND is constant, so each release includes only its views.
#![no_std]
mod ui;
use ui::{Record, ServiceInput as Input, ServiceOutput as Output, SERVICE_KIND as KIND};

#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

// An earlier TUI1 runtime must not look like a functioning agenda.
#[no_mangle]
pub extern "C" fn tasc_event(_: u32, _: u32, state: u32) -> u32 {
    state
}
#[no_mangle]
pub extern "C" fn tasc_view(_: u32, field: u32) -> u32 {
    match field {
        3 => b"Update Core\0".as_ptr() as u32,
        4 => b"Services required\0".as_ptr() as u32,
        _ => 0,
    }
}

const CALENDAR: u8 = 1;
const CLOCK: u8 = 2;
const TASKS: u8 = 3;
const TIMER: u8 = 4;
const DAY: u32 = 1440;
const FIRST: u32 = 10957; // 2000-01-01
const END: u32 = FIRST + 36525;
const EMPTY: Record = Record {
    local: 0,
    kind: KIND,
    lead: 0,
    flags: 0,
    repeat: 0,
    title: [0; 80],
    reserved: [0; 8],
};

fn text(bytes: &[u8]) -> &str {
    let len = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    core::str::from_utf8(&bytes[..len]).unwrap_or("")
}

fn matches_app(r: &Record) -> bool {
    r.kind == KIND || (KIND == CLOCK && r.kind == TIMER)
}

// Gregorian dates for 2000..2099. No signed time arithmetic or heap allocation.
fn year_day(y: u32) -> u32 {
    FIRST + y * 365 + (y + 3) / 4
}
fn month_len(y: u32, m: u32) -> u32 {
    match m {
        2 if y % 4 == 0 => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

fn date(day: u32) -> (u32, u32, u32) {
    let day = day.clamp(FIRST, END - 1);
    let mut y = (day - FIRST) / 365;
    if year_day(y) > day {
        y -= 1;
    }
    let mut d = day - year_day(y);
    let mut m = 1;
    while d >= month_len(y, m) {
        d -= month_len(y, m);
        m += 1;
    }
    (2000 + y, m, d + 1)
}

fn parse_date(value: u32) -> Option<u32> {
    let year = value / 10000;
    let month = value / 100 % 100;
    let day = value % 100;
    if !(2000..2100).contains(&year)
        || !(1..=12).contains(&month)
        || day == 0
        || day > month_len(year, month)
    {
        return None;
    }
    let mut base = year_day(year - 2000);
    for m in 1..month {
        base += month_len(year, m);
    }
    Some(base + day - 1)
}

struct Line<'a> {
    bytes: &'a mut [u8; 64],
    len: usize,
}

impl Line<'_> {
    fn push(&mut self, byte: u8) {
        if self.len < 63 {
            self.bytes[self.len] = byte;
            self.len += 1;
        }
    }
    fn add(&mut self, value: &str) {
        let n = value.len().min(63 - self.len);
        if value.is_char_boundary(n) {
            self.bytes[self.len..self.len + n].copy_from_slice(&value.as_bytes()[..n]);
            self.len += n;
        }
    }
    fn number(&mut self, mut value: u32, width: usize) {
        let mut buf = [0; 8];
        for i in (0..width).rev() {
            buf[i] = b'0' + (value % 10) as u8;
            value /= 10;
        }
        for &b in &buf[..width] {
            self.push(b);
        }
    }
    fn date(&mut self, stamp: u32, day_first: bool) {
        let (y, m, d) = date(stamp / DAY);
        let (first, second) = if day_first { (d, m) } else { (m, d) };
        self.number(first, 2);
        self.push(b'/');
        self.number(second, 2);
        self.push(b'/');
        self.number(y, 4);
    }
    fn time(&mut self, stamp: u32, hour12: bool) {
        let h = stamp / 60 % 24;
        self.number(if hour12 { (h + 11) % 12 + 1 } else { h }, 2);
        self.push(b':');
        self.number(stamp % 60, 2);
        if hour12 {
            self.add(if h < 12 { " AM" } else { " PM" });
        }
    }
    fn stamp(&mut self, stamp: u32, input: &Input) {
        if stamp == 0 {
            self.add(input.tr("No deadline", "Nessuna scadenza"));
            return;
        }
        self.date(stamp, input.day_first != 0);
        self.push(b' ');
        self.time(stamp, input.hour12 != 0);
    }
    // Return the remainder for wrapping. Never cut a multi-byte codepoint.
    fn piece<'a>(&mut self, value: &'a str, limit: usize) -> &'a str {
        for (width, (offset, c)) in value.char_indices().enumerate() {
            if width == limit || self.len + offset + c.len_utf8() > 63 {
                self.add(&value[..offset]);
                return &value[offset..];
            }
        }
        self.add(value);
        ""
    }
}

impl Output {
    fn line(&mut self, n: usize) -> Line<'_> {
        self.lines[n].fill(0);
        Line {
            bytes: &mut self.lines[n],
            len: 0,
        }
    }
    fn title(&mut self, mut value: &str) {
        for row in 1..=4 {
            value = self.line(row).piece(value, 23);
            if value.is_empty() {
                break;
            }
        }
    }
    fn keys(&mut self, a: &str, b: &str, c: &str) {
        self.line(9).add(a);
        self.line(10).add(b);
        self.line(11).add(c);
    }
}

impl Input {
    fn tr<'a>(&self, en: &'a str, it: &'a str) -> &'a str {
        if self.italian == 0 {
            en
        } else {
            it
        }
    }
    fn record(&self, slot: u8) -> Option<&Record> {
        self.records
            .get(slot.wrapping_sub(1) as usize)
            .filter(|r| matches_app(r))
    }
    fn weekday(&self, day: u32) -> u32 {
        (day + if self.sunday_first == 0 { 3 } else { 4 }) % 7
    }
    fn alarm(&self, lead: u8) -> &str {
        match lead {
            0 => self.tr("On time", "In orario"),
            10 => self.tr("10 minutes early", "10 minuti prima"),
            60 => self.tr("1 hour early", "1 ora prima"),
            _ => self.tr("Off", "Disattivato"),
        }
    }
    fn repetition(&self, repeat: u8) -> &str {
        match repeat {
            1 => self.tr("Daily", "Ogni giorno"),
            2 => self.tr("Weekly", "Ogni settimana"),
            3 => self.tr("Monthly", "Ogni mese"),
            _ => self.tr("Once", "Una volta"),
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Page {
    List,
    Detail,
    Delete,
    Title,
    Date,
    Time,
    Lead,
    Repeat,
    Month,
    Week,
    Watch,
    Countdown,
    World,
}
use Page::*;

struct App {
    page: Page,
    slot: u8,
    target: u8,
    draft: Record,
    replace: bool,
    value: u32,
    digits: usize,
    focus: u32,
    problem: u8,
    running: bool,
    start: u32,
    elapsed: u32,
}

const NEW: App = App {
    page: List,
    slot: 0,
    target: 0,
    draft: EMPTY,
    replace: true,
    value: 0,
    digits: 0,
    focus: FIRST,
    problem: 0,
    running: false,
    start: 0,
    elapsed: 0,
};

impl App {
    fn go(&mut self, page: Page) {
        self.page = page;
        self.value = 0;
        self.digits = 0;
        self.replace = true;
        self.problem = 0;
    }
    fn begin(&mut self, input: &Input, edit: bool) {
        self.target = if edit { self.slot } else { 0 };
        self.draft = input.record(self.target).copied().unwrap_or(EMPTY);
        if self.draft.local == 0 {
            self.draft.local = (input.local + 5).min(END * DAY - 1);
        }
        if !edit {
            if input.grants & 4 == 0 {
                self.draft.lead = 255;
            }
            if KIND == CLOCK {
                let name = input.tr("Alarm", "Sveglia");
                self.draft.title[..name.len()].copy_from_slice(name.as_bytes());
            }
        }
        self.go(Title);
    }
    fn edit_text(&mut self, input: &Input, erase: bool) {
        let title = &mut self.draft.title;
        let old = text(title);
        if erase {
            if let Some((i, _)) = old.char_indices().last() {
                title[i..].fill(0);
            }
        } else {
            let from = if self.replace { 0 } else { old.len() };
            let add = text(&input.text);
            if add.is_empty() || add.chars().any(|c| c.is_control()) || from + add.len() > 79 {
                self.problem = 6;
                return;
            }
            title[from..].fill(0);
            title[from..from + add.len()].copy_from_slice(add.as_bytes());
        }
        self.replace = false;
    }
    fn edit_number(&mut self, input: &Input, erase: bool) {
        if erase {
            self.value /= 10;
            self.digits = self.digits.saturating_sub(1);
            return;
        }
        let max = if self.page == Date { 8 } else { 4 };
        let add = text(&input.text);
        if self.digits + add.len() > max || !add.bytes().all(|b| b.is_ascii_digit()) {
            self.problem = 4;
            return;
        }
        for b in add.bytes() {
            self.value = self.value * 10 + (b - b'0') as u32;
            self.digits += 1;
        }
    }
    fn commit(&mut self, output: &mut Output) -> u32 {
        output.record = self.draft;
        output.slot = self.target;
        1
    }
    fn wizard(&mut self, action: u32, input: &Input, out: &mut Output) -> u32 {
        if action == 7 {
            self.go(if self.target == 0 { List } else { Detail });
            return 0;
        }
        if action == 8 || action == 9 {
            match self.page {
                Title => self.edit_text(input, action == 9),
                Date | Time => self.edit_number(input, action == 9),
                _ => {}
            }
            return 0;
        }
        let previous = action == 2 || action == 11;
        let next = action == 4 || action == 10;
        if previous && self.page == Date && KIND == TASKS {
            self.draft.local = 0;
            self.draft.lead = 255;
            self.draft.repeat = 0;
            self.draft.flags &= 2;
            return self.commit(out);
        }
        if matches!(action, 2 | 4 | 5 | 6 | 10 | 11) && matches!(self.page, Lead | Repeat) {
            let jump = if previous || action == 5 { 3 } else { 1 };
            if self.page == Lead {
                let seq = [0, 10, 60, 255];
                let idx = seq.iter().position(|&n| n == self.draft.lead).unwrap_or(0);
                self.draft.lead = seq[(idx + jump) % 4];
            } else {
                self.draft.repeat = (self.draft.repeat + jump as u8) % 4;
            }
        } else if previous {
            self.go(match self.page {
                Date => Title,
                Time => Date,
                _ if self.target == 0 => List,
                _ => Detail,
            });
        } else if action == 3 || next {
            match self.page {
                Title if text(&self.draft.title).trim_matches(' ').is_empty() => self.problem = 6,
                Title => self.go(Date),
                Date => {
                    if self.digits != 0 {
                        if self.digits != 8 {
                            self.problem = 4;
                            return 0;
                        }
                        if let Some(day) = parse_date(self.value) {
                            self.draft.local = day * DAY + self.draft.local % DAY;
                        } else {
                            self.problem = 4;
                            return 0;
                        }
                    }
                    self.go(Time);
                }
                Time => {
                    if self.digits != 0 {
                        if self.digits != 4 || self.value / 100 >= 24 || self.value % 100 >= 60 {
                            self.problem = 4;
                            return 0;
                        }
                        self.draft.local =
                            self.draft.local / DAY * DAY + self.value / 100 * 60 + self.value % 100;
                    }
                    self.go(Lead);
                }
                Lead => self.go(Repeat),
                Repeat => {
                    if input.record(self.target).is_some_and(|r| {
                        (r.local, r.lead, r.repeat)
                            != (self.draft.local, self.draft.lead, self.draft.repeat)
                    }) {
                        self.draft.flags &= 2;
                    }
                    return self.commit(out);
                }
                _ => {}
            }
        }
        0
    }

    fn period(&mut self, action: u32) {
        let month = self.page == Month;
        let forward = matches!(action, 3 | 10 | 6);
        if matches!(action, 2 | 3 | 10 | 11) && month {
            let (y, m, d) = date(self.focus);
            let ym = ((y - 2000) * 12 + m - 1 + if forward { 1 } else { 1199 }) % 1200;
            let y = ym / 12;
            let m = ym % 12 + 1;
            self.focus =
                parse_date((y + 2000) * 10000 + m * 100 + d.min(month_len(y, m))).unwrap_or(FIRST);
        } else if matches!(action, 2 | 3 | 5 | 6 | 10 | 11) {
            let diff = if action == 5 || action == 6 { 1 } else { 7 };
            self.focus = if forward {
                self.focus + diff
            } else {
                self.focus - diff
            }
            .clamp(FIRST, END - 1);
        } else if action == 4 && month {
            self.go(Week);
        } else if action == 7 || action == 4 {
            self.go(List);
        }
    }

    fn clock(&mut self, action: u32, input: &Input, out: &mut Output) -> u32 {
        if action == 7 {
            self.go(List);
        }
        match self.page {
            Watch => match action {
                2 => {
                    self.elapsed = 0;
                    self.running = false;
                }
                3 => {
                    if self.running {
                        self.elapsed = self
                            .elapsed
                            .wrapping_add(input.uptime.wrapping_sub(self.start));
                    } else {
                        self.start = input.uptime;
                    }
                    self.running = !self.running;
                }
                4 | 10 => self.go(Countdown),
                _ => {}
            },
            Countdown => match action {
                2 => self.go(Watch),
                4 | 10 => self.go(World),
                8 | 9 => self.edit_number(input, action == 9),
                3 if (1..=1440).contains(&self.value) => {
                    self.target = 0;
                    self.draft = Record {
                        local: input.local + self.value,
                        kind: TIMER,
                        ..EMPTY
                    };
                    self.draft.title[..5].copy_from_slice(b"Timer");
                    return self.commit(out);
                }
                3 => self.problem = 4,
                _ => {}
            },
            World => match action {
                2 | 11 => self.go(Countdown),
                3 | 4 | 10 => self.go(List),
                _ => {}
            },
            _ => {}
        }
        0
    }

    fn step(&mut self, action: u32, input: &Input, out: &mut Output, list: &[u8]) -> u32 {
        if action == 1 {
            *self = NEW;
        }
        if action == 0 && input.result > 0 {
            if input.result == 1 {
                self.go(List);
                self.slot = input.slot;
            }
            self.problem = input.result;
        } else if action != 0 {
            self.problem = 0;
        }
        if input.grants & 1 == 0 {
            *self = NEW;
            self.problem = 2;
            return if action == 7 { 3 } else { 0 };
        }
        if input.record(self.slot).is_none() {
            self.slot = list.first().copied().unwrap_or(0);
            if matches!(self.page, Detail | Delete) {
                self.go(List);
            }
        }
        if action <= 1 {
            return 0;
        }
        match self.page {
            List => match action {
                2 => self.begin(input, false),
                3 if self.slot != 0 => self.go(Detail),
                3 => self.begin(input, false),
                4 if KIND == CALENDAR => {
                    self.focus = input.local / DAY;
                    self.go(Month);
                }
                4 if KIND == CLOCK => self.go(Watch),
                4 if KIND == TASKS && self.slot != 0 => {
                    self.draft = *input.record(self.slot).unwrap();
                    self.target = self.slot;
                    self.draft.flags ^= 2;
                    return self.commit(out);
                }
                5 | 6 | 10 | 11 if !list.is_empty() => {
                    let i = list.iter().position(|&slot| slot == self.slot).unwrap_or(0);
                    let k = if action == 5 || action == 11 {
                        list.len() - 1
                    } else {
                        1
                    };
                    self.slot = list[(i + k) % list.len()];
                }
                7 => return 3,
                _ => {}
            },
            Detail => match action {
                2 => self.begin(input, true),
                3 => {
                    self.draft = *input.record(self.slot).unwrap();
                    self.target = self.slot;
                    if KIND == TASKS {
                        self.draft.flags ^= 2;
                    } else {
                        self.draft.flags |= 1;
                    }
                    return self.commit(out);
                }
                4 => self.go(Delete),
                7 => self.go(List),
                _ => {}
            },
            Delete if action == 3 => {
                out.slot = self.slot;
                return 2;
            }
            Delete if matches!(action, 2 | 4 | 7) => self.go(Detail),
            Delete => {}
            Month | Week if KIND == CALENDAR => self.period(action),
            Watch | Countdown | World if KIND == CLOCK => return self.clock(action, input, out),
            _ => return self.wizard(action, input, out),
        }
        0
    }
    fn draw_period(&self, input: &Input, out: &mut Output) {
        let tr = |a, b| input.tr(a, b);
        let (y, m, d) = date(self.focus);
        let mut title = out.line(0);
        title.add(if self.page == Month {
            tr("Month ", "Mese ")
        } else {
            tr("Week ", "Settim. ")
        });
        title.date(self.focus * DAY, input.day_first != 0);
        if self.page == Month {
            out.line(1).add(if input.sunday_first == 0 {
                tr("Mo Tu We Th Fr Sa Su", "Lu Ma Me Gi Ve Sa Do")
            } else {
                tr("Su Mo Tu We Th Fr Sa", "Do Lu Ma Me Gi Ve Sa")
            });
            let first = self.focus + 1 - d;
            let skip = input.weekday(first);
            let mut marks = 0u32;
            for r in &input.records {
                let index = (r.local / DAY).wrapping_sub(first);
                if matches_app(r) && index < 31 {
                    marks |= 1 << index;
                }
            }
            for week in 0..6 {
                let mut row = out.line(week + 2);
                for day in 0..7 {
                    let i = (week as u32 * 7 + day).wrapping_sub(skip);
                    if i < month_len(y, m) {
                        row.number(i + 1, 2);
                        row.push(if marks & (1 << i) != 0 {
                            b'*'
                        } else if i + 1 == d {
                            b'<'
                        } else {
                            b' '
                        });
                    } else {
                        row.add("   ");
                    }
                }
            }
            out.line(8)
                .add(tr("* event   < focus", "* evento  < selezione"));
        } else {
            let start = self.focus - input.weekday(self.focus);
            let mut days: [(Option<&Record>, u8); 7] = [(None, 0); 7];
            for record in &input.records {
                let index = (record.local / DAY).wrapping_sub(start);
                if matches_app(record) && index < 7 {
                    let (first, count) = &mut days[index as usize];
                    *count += 1;
                    if first.is_none_or(|old| old.local > record.local) {
                        *first = Some(record);
                    }
                }
            }
            for (k, (next, count)) in days.into_iter().enumerate() {
                let k = k as u32;
                let day = start + k;
                if !(FIRST..END).contains(&day) {
                    continue;
                }
                let mut row = out.line(k as usize + 1);
                row.push(if self.focus == day { b'>' } else { b' ' });
                let weekday = ((day + 3) % 7) as usize;
                row.add(if input.italian != 0 {
                    ["Lu", "Ma", "Me", "Gi", "Ve", "Sa", "Do"][weekday]
                } else {
                    ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"][weekday]
                });
                row.push(b' ');
                row.number(date(day).2, 2);
                row.push(b' ');
                if let Some(record) = next {
                    row.push(if count == 1 { b' ' } else { b'+' });
                    row.piece(text(&record.title), 15);
                }
            }
            out.line(8).add(tr("+ more events", "+ altri eventi"));
        }
        out.keys(
            tr("Prev", "Prec."),
            tr("Next", "Succ."),
            if self.page == Month {
                tr("Week", "Sett.")
            } else {
                tr("List", "Lista")
            },
        );
    }

    fn draw(&self, input: &Input, out: &mut Output, list: &[u8]) {
        let tr = |a, b| input.tr(a, b);
        let back = tr("Back", "Ind.");
        let next = tr("Next", "Avanti");
        let done = if input.record(self.slot).is_some_and(|r| r.flags & 2 != 0) {
            tr("Undo", "Riapri")
        } else {
            tr("Done", "Fatto")
        };
        let name = match KIND {
            CALENDAR => tr("Calendar", "Calendario"),
            TASKS => tr("Tasks", "Attività"),
            _ => tr("Alarms", "Sveglie"),
        };
        out.line(0).add(name);
        if input.grants & 1 == 0 {
            out.line(2).add(tr("Read access denied", "Lettura negata"));
            out.line(4)
                .add(tr("Settings > Permissions", "Impostazioni > Permessi"));
            return;
        }
        match self.page {
            List => {
                out.line(1).stamp(input.local, input);
                if list.is_empty() {
                    out.line(3).add(match KIND {
                        CALENDAR => tr("No appointments", "Nessun appuntamento"),
                        TASKS => tr("No tasks", "Nessuna attività"),
                        _ => tr("No alarms", "Nessuna sveglia"),
                    });
                } else {
                    let position = list.iter().position(|&s| s == self.slot).unwrap_or(0);
                    for (n, &slot) in list.iter().skip(position / 3 * 3).take(3).enumerate() {
                        let record = input.record(slot).unwrap();
                        let mut row = out.line(n * 2 + 2);
                        row.push(if slot == self.slot { b'>' } else { b' ' });
                        if KIND == TASKS {
                            row.add(if record.flags & 2 != 0 { "[x]" } else { "[ ]" });
                        }
                        row.piece(text(&record.title), if KIND == TASKS { 19 } else { 22 });
                        let mut stamp = out.line(n * 2 + 3);
                        stamp.push(b' ');
                        stamp.stamp(record.local, input);
                        if record.repeat != 0 {
                            stamp.add(" *");
                        }
                    }
                    let mut line = out.line(8);
                    line.number((position + 1) as u32, 2);
                    line.push(b'/');
                    line.number(list.len() as u32, 2);
                    line.add(tr("  Up/down", "  Su/giu"));
                }
                out.keys(
                    tr("New", "Nuovo"),
                    if list.is_empty() {
                        tr("Add", "Crea")
                    } else {
                        tr("Open", "Apri")
                    },
                    match KIND {
                        CALENDAR => tr("Month", "Mese"),
                        CLOCK => tr("Watch", "Crono"),
                        _ if list.is_empty() => "",
                        _ => done,
                    },
                );
            }
            Detail | Delete => {
                let r = input.record(self.slot).unwrap();
                out.title(text(&r.title));
                out.line(5).stamp(r.local, input);
                if self.page == Delete {
                    out.line(7)
                        .add(tr("Delete this item?", "Eliminare la voce?"));
                    out.keys(back, tr("Delete", "Elimina"), "");
                } else {
                    out.line(6).add(input.alarm(r.lead));
                    out.line(7).add(input.repetition(r.repeat));
                    if r.flags & 1 != 0 {
                        out.line(8).add(tr("Acknowledged", "Già letto"));
                    }
                    out.keys(
                        tr("Edit", "Modif."),
                        if KIND == TASKS {
                            done
                        } else {
                            tr("Ack", "Letto")
                        },
                        tr("Delete", "Elimina"),
                    );
                }
            }
            Title => {
                out.line(0).add(tr("Title", "Titolo"));
                out.title(text(&self.draft.title));
                out.input = 1;
                out.line(8)
                    .add(tr("Up to 79 UTF-8 bytes", "Max 79 byte UTF-8"));
                out.keys(back, next, "");
            }
            Date | Time => {
                let day = self.page == Date;
                out.line(0).add(if day {
                    tr("Date", "Data")
                } else {
                    tr("Time", "Ora")
                });
                out.line(2).stamp(self.draft.local, input);
                let mut line = out.line(4);
                line.number(self.value, self.digits);
                for _ in self.digits..if day { 8 } else { 4 } {
                    line.push(b'_');
                }
                out.input = 2;
                out.line(8).add(if day {
                    tr("YYYYMMDD", "AAAAMMGG")
                } else {
                    tr("HHMM (24 hour)", "HHMM (24 ore)")
                });
                out.keys(
                    if day && KIND == TASKS {
                        tr("No due", "Senza")
                    } else {
                        back
                    },
                    next,
                    "",
                );
            }
            Lead | Repeat => {
                let lead = self.page == Lead;
                out.line(0).add(if lead {
                    tr("Reminder", "Promemoria")
                } else {
                    tr("Repeat", "Ripeti")
                });
                out.line(1).piece(text(&self.draft.title), 23);
                out.line(2).stamp(self.draft.local, input);
                out.line(4).add(if lead {
                    input.alarm(self.draft.lead)
                } else {
                    input.repetition(self.draft.repeat)
                });
                if input.grants & 4 == 0 && self.draft.lead != 255 {
                    out.line(8).add(tr("Alerts denied", "Avvisi non abilitati"));
                }
                out.keys("-", if lead { next } else { tr("Save", "Salva") }, "+");
            }
            Month | Week if KIND == CALENDAR => self.draw_period(input, out),
            Watch if KIND == CLOCK => {
                out.line(0).add(tr("Stopwatch", "Cronometro"));
                let seconds = self.elapsed.wrapping_add(if self.running {
                    input.uptime.wrapping_sub(self.start)
                } else {
                    0
                });
                let mut line = out.line(3);
                line.number(seconds / 3600, if seconds >= 360000 { 7 } else { 2 });
                line.push(b':');
                line.number(seconds / 60 % 60, 2);
                line.push(b':');
                line.number(seconds % 60, 2);
                out.keys(
                    tr("Reset", "Azzera"),
                    if self.running {
                        tr("Pause", "Pausa")
                    } else {
                        tr("Start", "Avvia")
                    },
                    "Timer",
                );
            }
            Countdown if KIND == CLOCK => {
                out.line(0).add("Timer");
                out.line(2).add(tr("Minutes (1-1440)", "Minuti (1-1440)"));
                out.line(4).number(self.value, self.digits);
                out.input = 2;
                out.keys(back, tr("Start", "Avvia"), tr("World", "Mondo"));
            }
            World if KIND == CLOCK => {
                out.line(0).add(tr("World clocks", "Ora nel mondo"));
                for (n, city) in [
                    tr("Rome", "Roma"),
                    tr("London", "Londra"),
                    "Tokyo",
                    "New York",
                    "Sydney",
                ]
                .iter()
                .enumerate()
                {
                    let mut line = out.line(n + 1);
                    line.add(city);
                    while line.len < 11 {
                        line.push(b' ');
                    }
                    let stamp = input.world[n];
                    if stamp == 0 {
                        line.add("--:--");
                    } else {
                        line.time(stamp, input.hour12 != 0);
                        if stamp / DAY > input.local / DAY {
                            line.add(" +1");
                        }
                        if stamp / DAY < input.local / DAY {
                            line.add(" -1");
                        }
                    }
                }
                out.keys(back, name, "");
            }
            _ => unreachable!(),
        }
        if self.problem != 0 {
            out.line(8).add(match self.problem {
                1 => tr("Saved", "Salvato"),
                2 => tr("Permission denied", "Permesso negato"),
                3 => tr("Storage full", "Memoria piena"),
                4 => tr("Invalid date or value", "Dato non valido"),
                6 => tr("Check title", "Controlla titolo"),
                _ => tr("Storage error", "Errore memoria"),
            });
        }
    }
}

fn service(action: u32, input: &Input, output: &mut Output) -> u32 {
    static mut APP: App = NEW;
    let app = unsafe { &mut *core::ptr::addr_of_mut!(APP) };
    // Stable ordering, with undated tasks following scheduled entries.
    let mut list = [0; 32];
    let mut count = 0;
    for (n, r) in input.records.iter().enumerate() {
        if !matches_app(r) {
            continue;
        }
        let i = list[..count].partition_point(|&slot| {
            input.records[slot as usize - 1].local.wrapping_sub(1) <= r.local.wrapping_sub(1)
        });
        list.copy_within(i..count, i + 1);
        list[i] = (n + 1) as u8;
        count += 1;
    }
    let list = &list[..count];
    let op = app.step(action, input, output, list);
    if op == 0 {
        app.draw(input, output, list);
    }
    op
}
