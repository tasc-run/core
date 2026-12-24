// SPDX-License-Identifier: MPL-2.0
#![no_std]
mod ui;
use ui::SqliteEntriesRow as Entry;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

static mut ROWS: [u8; 512] = [0; 512];
static mut VALUE: [u8; 12] = [0; 12];
static mut CAPTION: [u8; 8] = *b"Page 01\0";

#[no_mangle]
pub extern "C" fn tasc_data() -> u32 {
    core::ptr::addr_of!(ROWS) as u32
}

fn fill() {
    // Change the selected page before borrowing the data window.
    if Entry::read(unsafe { &*core::ptr::addr_of!(ROWS) }, 0).is_some()
        && !ui::db_page(ui::db_current_page() + 1)
    {
        return;
    }
    let base = ui::db_current_page() * 32;
    let rows = unsafe { &mut *core::ptr::addr_of_mut!(ROWS) };
    for i in 0..32 {
        let n = (base + i + 1) as i32;
        Entry {
            col_sequence: n,
            col_amount: 100 + n,
            col_balance: 10_000_000_000 + i64::from(n) * 10,
        }
        .write(rows, i as usize);
    }
}

#[no_mangle]
pub extern "C" fn tasc_event(event: u32, key: u32, _: u32) -> u32 {
    let action = if event == 7 { key as u8 } else { 0 };
    match action {
        b'1' => {
            ui::db_page(0);
        }
        b'2' => {
            ui::db_page(32);
        }
        b'3' => {
            ui::db_page(ui::DB_PAGES - 1);
        }
        b'f' => fill(),
        _ => (),
    }
    let page = ui::db_current_page() as u8 + 1;
    unsafe {
        CAPTION[5] = b'0' + page / 10;
        CAPTION[6] = b'0' + page % 10;
    }
    // Read through the SDK on every selection, including restore.
    let index = if action == b'l' { 31 } else { 0 };
    let value = unsafe { &mut *core::ptr::addr_of_mut!(VALUE) };
    value[0] = 0;
    let Ok(Some(i)) = ui::query_posted(0, index) else {
        return 0;
    };
    let rows = unsafe { &mut *core::ptr::addr_of_mut!(ROWS) };
    let Some(mut row) = Entry::read(rows, i) else {
        return 0;
    };
    if action == b'a' {
        row.col_amount = row.col_amount.saturating_add(1);
        row.col_balance = row.col_balance.saturating_add(1);
        row.write(rows, i);
    }
    let mut n = row.col_balance as u64;
    for digit in value[..11].iter_mut().rev() {
        *digit = b'0' + (n % 10) as u8;
        n /= 10;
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
