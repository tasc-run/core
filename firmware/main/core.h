// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdint.h>

// Shared, allocation-free ABI. A single firmware image links exactly one core.
enum { NOTE_BYTES = 512, CORE_RUST = 1, CORE_TINYGO = 2 };
typedef enum { SPLASH, HOME, STATUS, ABOUT, NOTES, SETTINGS, TIMER, DEVICE, POWER, SLEEP } Page;
typedef enum { BOOT, COMMAND, WRITE_RESULT } Event;
typedef enum { SHOW = 1, HELP, FRAME, REBOOT, UNKNOWN, WRITE, SAVED, ERROR_NOTE,
               TEXT_PREV, TEXT_NEXT, THEME_PREV, THEME_NEXT, SAVER_TOGGLE, SENSORS_TOGGLE } Action;

// Inputs occupy the low four bits. Core computes the effective policy in bits 4 and 5.
enum { POWER_SAVER = 1, POWER_BLOCK_SENSORS = 2, POWER_SLEEPING = 4,
       POWER_CHARGING = 8, POWER_SAVING = 16, POWER_SENSORS_BLOCKED = 32 };

typedef struct {
    uint8_t page;
    uint8_t selection;
    uint8_t storage;
    char note[NOTE_BYTES + 1];
} CoreState;
_Static_assert(sizeof(CoreState) == 516, "Core ABI size mismatch");

uint32_t tasc_identity(void);
// The driver supplies the board profile and successful probes. Core intersects
// these with policy before comparing an app's required features.
uint32_t tasc_enabled(uint32_t supported, uint32_t ready, uint32_t allowed);
uint32_t tasc_missing(uint32_t enabled, uint32_t required);
// battery is a percentage or UINT32_MAX when no reading is available.
uint32_t tasc_power(uint32_t flags, uint32_t battery);
// BOOT and WRITE_RESULT receive the stored bytes or UINT32_MAX on I/O failure.
// COMMAND receives a complete line without the delimiter. On WRITE the driver
// must persist draft and return WRITE_RESULT with the same draft and readback.
// All buffers are disjoint, owned by the caller and borrowed for this call only.
uint32_t tasc_step(uint32_t event, CoreState *state, const uint8_t *input,
                   uint32_t length, uint8_t draft[NOTE_BYTES + 1]);
