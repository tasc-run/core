// SPDX-License-Identifier: MPL-2.0
#![no_std]
mod ui;
use ui::SqliteEntriesRow as Entry;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

// The runtime replaces this window on a page switch. Borrow it only between host calls.
static mut ROWS: [u8; 512] = [0; 512];
static mut VALUE: [u8; 17] = [0; 17];
static mut CAPTION: [u8; 12] = *b"Page 1 of 8\0";

#[no_mangle]
pub extern "C" fn tasc_data() -> u32 {
    core::ptr::addr_of!(ROWS) as u32
}

fn show(text: &[u8]) {
    let value = unsafe { &mut *core::ptr::addr_of_mut!(VALUE) };
    value[..text.len()].copy_from_slice(text);
    value[text.len()] = 0;
}

fn show_entry(position: usize, add: bool) {
    let rows = unsafe { &mut *core::ptr::addr_of_mut!(ROWS) };
    let Some(mut row) = Entry::read(rows, position) else {
        return show(b"Empty");
    };
    if add {
        row.col_amount = row.col_amount.saturating_add(1);
        row.col_balance = row.col_balance.saturating_add(1);
        row.write(rows, position);
    }
    let mut digits = [0; 16];
    let mut start = digits.len();
    let mut n = row.col_balance;
    if !(0..10_000_000_000_000_000).contains(&n) {
        return show(b"Out of range");
    }
    loop {
        start -= 1;
        digits[start] = b'0' + (n % 10) as u8;
        n /= 10;
        if n == 0 {
            break;
        }
    }
    show(&digits[start..]);
}

fn fill() {
    let base = ui::db_current_page() * 32;
    let rows = unsafe { &mut *core::ptr::addr_of_mut!(ROWS) };
    for i in 0..32 {
        let sequence = (base + i + 1) as i32;
        Entry {
            col_sequence: sequence,
            col_amount: 100 + sequence,
            col_balance: 10_000_000_000 + i64::from(sequence) * 10,
        }
        .write(rows, i as usize);
    }
    show(b"Filled 32");
}

#[no_mangle]
pub extern "C" fn tasc_event(event: u32, key: u32, _: u32) -> u32 {
    if event == 0 {
        show_entry(0, false);
    } else if event == 7 {
        match key as u8 {
            b'1'..=b'8' => {
                if ui::db_page(key - u32::from(b'1')) {
                    show_entry(0, false);
                } else {
                    show(b"Save first");
                }
            }
            b'f' => fill(),
            b'a' => show_entry(0, true),
            b'q' | b'l' => match ui::query_posted(0, if key == u32::from(b'q') { 0 } else { 31 }) {
                Ok(Some(i)) => show_entry(i, false),
                Ok(None) => show(b"Empty"),
                Err(()) => show(b"Query failed"),
            },
            _ => (),
        }
    }
    let page = ui::db_current_page();
    unsafe {
        CAPTION[5] = b'1' + page as u8;
        CAPTION[10] = b'0' + ui::DB_PAGES as u8;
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
