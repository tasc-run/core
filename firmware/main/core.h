// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdint.h>

// Shared, allocation-free ABI. A single firmware image links exactly one core.
enum { NOTE_BYTES = 512, CORE_RUST = 1, CORE_TINYGO = 2 };
typedef enum { SPLASH, HOME, STATUS, ABOUT, NOTES, SETTINGS, TIMER, DEVICE, POWER, SLEEP, CALENDAR, CLOCK_PAGE, FINDER } Page;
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

// Finder simulation. Low nibble = phase, bits 4-5 = phone, 6 = ringing,
// 7 = found. Phone zero is local. UINT32_MAX rejects a transition.
uint32_t tasc_find(uint32_t state, uint32_t event, uint32_t phone);

// Find mesh. Flags by bit: consent, blocked, origin, direct witness, relay,
// gateway, owner, fresh fix, online, duplicate, queue full, matching session.
// Exactly one role. Age in seconds. Returns 0 drop, 1 fix, 2 beacon,
// 3 sighting, 4 forward, 5 queue, 6 deliver or 7 accept.
uint32_t tasc_find_route(uint32_t flags, uint32_t age, uint32_t hops);

// The system agenda uses 16 fixed-width records. UTC minutes of Unix time,
// zero when the 16-byte YYYY-MM-DD HH:MM input is invalid (2000 through 2099).
uint32_t tasc_minute(const uint8_t *stamp);
uint32_t tasc_stamp(uint32_t minute, uint8_t *out);
// Signed microdegrees, minutes east of UTC. 1440 means outside known areas.
int32_t tasc_zone(int32_t lat_e6, int32_t lon_e6, uint32_t utc_minute);
enum { AGENDA_CHECK, AGENDA_PUT, AGENDA_REMOVE, AGENDA_ACK, AGENDA_NEXT, AGENDA_PREV, AGENDA_DUE };
enum { AGENDA_SLOTS = 16, ENTRY_BYTES = 32, AGENDA_BYTES = AGENDA_SLOTS * ENTRY_BYTES };
// Each record is stamp[16], zero-padded printable ASCII title[14], lead, ack.
// Only PUT borrows entry. Returns a 1-based slot, 0 for no result or >16 on error.
uint32_t tasc_agenda(uint32_t op, uint8_t *records, uint32_t slot, const uint8_t *entry, uint32_t now);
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
