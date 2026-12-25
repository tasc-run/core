// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdbool.h>
#include "core.h"

typedef struct {
    int32_t delta;
    int16_t offset;
    uint8_t manual, version;
} TimePrefs;
_Static_assert(sizeof(TimePrefs) == 8, "Time preferences ABI");

typedef struct {
    TimePrefs saved, edit;
    uint32_t host, tick, gps_utc, gps_tick;
    int32_t lat, lon;
    bool fix, allowed, writable, replace, changed;
    unsigned field;
    char stamp[17];
    const char *error;
} SystemClock;

typedef struct {
    uint8_t records[AGENDA_BYTES], draft[ENTRY_BYTES], opened_stamp[16];
    SystemClock clock;
    uint32_t now;
    unsigned slot, mode, due;
    bool writable, creating, replace;
    const char *error;
} Calendar;

typedef bool (*AgendaLoad)(uint8_t *);
typedef bool (*AgendaSave)(const uint8_t *);

void calendar_load(Calendar *c, AgendaLoad load);
void calendar_open(Calendar *c);
typedef bool (*ClockSave)(const TimePrefs *);
void clock_open(Calendar *c);
void clock_input(Calendar *c, const char *key, ClockSave save);
void clock_screen(const Calendar *c, unsigned size);
int clock_offset(const Calendar *c, unsigned utc);
void calendar_refresh(Calendar *c);
bool calendar_sync(Calendar *c, const char *stamp, uint32_t tick);
bool calendar_poll(Calendar *c, uint32_t tick);
void calendar_input(Calendar *c, const char *key, AgendaLoad load, AgendaSave save);
void calendar_draw(const Calendar *c, unsigned size);
void calendar_banner(const Calendar *c, unsigned size);
void calendar_report(const Calendar *c, bool open, void (*line)(const char *));
