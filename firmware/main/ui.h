// SPDX-License-Identifier: MPL-2.0
#pragma once
#include "core.h"
#include "widget_page.h"
#include "../drivers/device.h"
#include <stdbool.h>

// One bit per pixel, most significant bit first. The driver supplies the palette.
enum { WIDTH = BOARD_WIDTH, HEIGHT = BOARD_HEIGHT, STRIDE = WIDTH / 8 };
_Static_assert(WIDTH == 240 && HEIGHT == 320 && BOARD_BITS == 1, "Unsupported display layout");
extern uint8_t pixels[HEIGHT][STRIDE];

typedef enum { BODY, COMPACT, SMALL, MINI, TITLE } Face;
enum { UI_SYSTEM, UI_LIGHT, UI_DARK };
enum { UI_POWER_ERROR = 64 };
unsigned ui_adjust(unsigned action, unsigned value);
void ui_device(unsigned selection, unsigned size, uint32_t supported, uint32_t ready, uint32_t enabled);
void ui_finder(unsigned selection, unsigned size, unsigned state, bool blocked, bool mesh);
void ui_power(unsigned selection, unsigned size, unsigned flags, unsigned battery);
void ui_sleep(unsigned size);
void ui_widgets(const WidgetLayout *keys, const char *value, const char *caption, unsigned focus, unsigned size);
void ui_launcher(unsigned selection, unsigned size, const char *app);
// Local stamps use YYYY-MM-DD HH:MM. Calendar borrows the current draft or
// selected entry. A reminder overlays the last 48 rows of a completed frame.
void ui_language(unsigned it);
void ui_sheet(const char *lines, unsigned size);
void ui_calendar(const char *now, const char *stamp, const char *title, const char *hint,
                 unsigned mode, unsigned lead, unsigned size);
void ui_pending(unsigned size, unsigned due);
void ui_reminder(const char *title, const char *stamp, unsigned size);
void ui_clock(const char *stamp, const char *zone, const char *hint, unsigned mode,
              unsigned automatic, unsigned size);
void ui_timer(unsigned remaining, unsigned duration, unsigned flags, unsigned size);
void ui_settings(unsigned selection, unsigned size, unsigned theme, bool error);
// Pass a target and the current heap/version on firmware, NULL for browser data.
void ui_system(Page page, unsigned selection, unsigned size, unsigned identity,
               bool storage, const char *detail, const char *target);

// Input is valid, NUL-terminated UTF-8. Selection offsets are byte boundaries.
enum { UI_WRITABLE = 1, UI_DIRTY = 2, UI_UNAVAILABLE = 4 };
void ui_notes(const char *text, unsigned start, unsigned end, unsigned flags, unsigned size);
