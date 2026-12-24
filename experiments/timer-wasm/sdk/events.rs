// SPDX-License-Identifier: MPL-2.0
//! tasc.events.v1. Guests own the state encoding. The host owns the clock and storage.
pub mod event {
    pub const RESTORE: u32 = 0;
    pub const TOGGLE: u32 = 1;
    pub const RESET: u32 = 2;
    pub const PREVIOUS: u32 = 3;
    pub const NEXT: u32 = 4;
    pub const ELAPSED: u32 = 5;
    pub const SUSPEND: u32 = 6;
}

pub mod field {
    pub const REMAINING: u32 = 0;
    pub const DURATION: u32 = 1;
    pub const RUNNING: u32 = 2;
}

#[macro_export]
macro_rules! export_app {
    ($event:path, $view:path) => {
        #[no_mangle]
        pub extern "C" fn tasc_event(event: u32, value: u32, state: u32) -> u32 {
            $event(event, value, state)
        }

        #[no_mangle]
        pub extern "C" fn tasc_view(state: u32, field: u32) -> u32 {
            $view(state, field)
        }

        #[panic_handler]
        fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
            core::arch::wasm32::unreachable()
        }
    };
}
