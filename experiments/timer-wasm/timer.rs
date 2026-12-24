// SPDX-License-Identifier: MPL-2.0
#![no_std]
#[path = "sdk/events.rs"]
mod sdk;
use sdk::{event, field};

const PRESETS: [u32; 5] = [60, 300, 900, 1500, 2700];
const DEFAULT: usize = 3;
const RUNNING: u32 = 1 << 24;

struct Timer {
    preset: usize,
    left: u32,
    running: bool,
}

impl Timer {
    fn decode(state: u32) -> Self {
        let index = ((state >> 16) & 0xff) as usize;
        let left = state & 0xffff;
        if state >> 25 != 0 || index == 0 || index > PRESETS.len() || left > PRESETS[index - 1] {
            return Self {
                preset: DEFAULT,
                left: PRESETS[DEFAULT],
                running: false,
            };
        }
        Self {
            preset: index - 1,
            left,
            running: left > 0 && state & RUNNING != 0,
        }
    }

    fn encode(&self) -> u32 {
        self.left | ((self.preset as u32 + 1) << 16) | (self.running as u32 * RUNNING)
    }
}

fn update(event: u32, value: u32, state: u32) -> u32 {
    let mut timer = Timer::decode(state);
    match event {
        event::RESTORE | event::SUSPEND => timer.running = false,
        event::TOGGLE => {
            if timer.left == 0 {
                timer.left = PRESETS[timer.preset];
            }
            timer.running = !timer.running;
        }
        event::RESET => {
            timer.left = PRESETS[timer.preset];
            timer.running = false;
        }
        event::PREVIOUS | event::NEXT if !timer.running => {
            let step = if event == event::NEXT {
                1
            } else {
                PRESETS.len() - 1
            };
            timer.preset = (timer.preset + step) % PRESETS.len();
            timer.left = PRESETS[timer.preset];
        }
        event::ELAPSED if timer.running => {
            timer.left = timer.left.saturating_sub(value);
            timer.running = timer.left > 0;
        }
        _ => {}
    }
    timer.encode()
}

fn view(state: u32, field: u32) -> u32 {
    let timer = Timer::decode(state);
    match field {
        field::REMAINING => timer.left,
        field::DURATION => PRESETS[timer.preset],
        field::RUNNING => timer.running as u32,
        _ => 0,
    }
}

export_app!(update, view);
