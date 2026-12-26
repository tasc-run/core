// SPDX-License-Identifier: MPL-2.0
#pragma once

#include <stdbool.h>
#include "core.h"
#include "finder.h"
#include "calendar.h"
#include "widget_page.h"

typedef struct {
    uint8_t version, text_size, theme;
} DisplayPrefs;
_Static_assert(sizeof(DisplayPrefs) == 3, "Display record format mismatch");

typedef struct {
    bool (*selected)(void);
    bool (*open)(void);
    bool (*action)(unsigned event, unsigned value);
    bool (*info)(uint32_t *, uint32_t *, bool *, bool *);
    bool (*access)(bool writable);
    void (*report)(void);
    uint32_t (*millis)(void);
    const WidgetPage *(*widgets)(void);
    bool (*input)(const char *line);
} EventDriver;

typedef struct {
    const char *target;
    const char *version;
    uint32_t (*free_heap)(void);
    bool (*init_storage)(char *restored);
    void (*line)(const char *text);
    bool (*load_note)(char *text);
    bool (*save_note)(const char *text);
    bool (*app)(const char *name, const char *current);
    bool (*can_write)(void);
    bool (*set_access)(bool writable);
    bool (*manage)(char *args, const char *current, char *restored);
    bool (*available)(void);
    // Missing record leaves the caller's defaults intact.
    bool (*load_display)(DisplayPrefs *prefs);
    bool (*save_display)(const DisplayPrefs *prefs);
    const EventDriver *events;
    bool (*load_power)(uint8_t *prefs);
    bool (*save_power)(uint8_t prefs);
    bool (*load_agenda)(uint8_t *records);
    bool (*save_agenda)(const uint8_t *records);
    bool (*load_clock)(TimePrefs *prefs);
    ClockSave save_clock;
    bool (*load_organizer)(void);
    unsigned (*service_kind)(void);
} Platform;

typedef struct {
    const Platform *platform;
    CoreState core;
    Finder finder;
    Calendar calendar;
    uint8_t text_size;
    uint8_t preferred_size;
    uint8_t theme;
    bool display_error;
    bool event_error;
    bool organizer_ready;
    bool receiver_clock;
    uint32_t paired_tick;
    uint8_t power_prefs;
    bool power_error;
    uint32_t power;
    uint32_t tick;
    bool invalid;
    uint8_t draft[NOTE_BYTES + 1];
    char input[sizeof "ui 15 512 512 " + 2 * NOTE_BYTES];
    unsigned used;
} Shell;

void shell_boot(Shell *shell, const Platform *platform);
void shell_poll(Shell *shell);
// Returns true only for a complete, valid reboot command.
bool shell_receive(Shell *shell, unsigned char byte);
