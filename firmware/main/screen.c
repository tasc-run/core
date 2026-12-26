// SPDX-License-Identifier: MPL-2.0
#include "screen.h"
#include "organizer.h"
#include "ui.h"
#include "capabilities.h"
#include "panel.h"

#include <stdio.h>
#include <string.h>

static bool dark;

void screen_edit(const Shell *shell, const char *text, unsigned start, unsigned end)
{
    dark = shell->theme == UI_DARK;
    unsigned flags = 0;
    if (!shell->core.storage) flags |= UI_UNAVAILABLE;
    else if (!shell->platform->can_write || shell->platform->can_write()) flags |= UI_WRITABLE;
    if (strcmp(text, shell->core.note)) flags |= UI_DIRTY;
    ui_notes(text, start, end, flags, shell->text_size);
    if (shell->calendar.due) ui_pending(shell->text_size, 1);
}

static void draw_page(const Shell *shell)
{
    const CoreState *state = &shell->core;
    dark = shell->theme == UI_DARK;
    ui_language(org_language());
    if (state->page == CALENDAR && shell->platform->load_organizer) {
        ui_sheet((const char *)org_mail() + ORG_LINES, shell->text_size);
        return;
    }
    if (state->page == CALENDAR) {
        calendar_draw(&shell->calendar, shell->text_size);
        return;
    }
    if (state->page == CLOCK_PAGE) {
        clock_screen(&shell->calendar, shell->text_size);
        return;
    }
    if (state->page == FINDER) {
        ui_finder(state->selection, shell->text_size, shell->finder.state, shell->finder.blocked, shell->finder.mesh);
        return;
    }
    if (state->page == DEVICE) {
        ui_device(state->selection, shell->text_size, BOARD_SUPPORTED, device_ready(), device_enabled());
        return;
    }
    if (state->page == POWER) {
        ui_power(state->selection, shell->text_size, shell->power | (shell->power_error ? UI_POWER_ERROR : 0), UINT32_MAX);
        return;
    }
    if (state->page == SLEEP) {
        ui_sleep(shell->text_size);
        return;
    }
    const EventDriver *events = shell->platform->events;
    const WidgetPage *widget = events && events->widgets ? events->widgets() : NULL;
    if (widget && state->page == HOME) {
        ui_launcher(state->selection, shell->text_size, widget->layout.title);
        return;
    }
    if (widget && state->page == TIMER) {
        ui_widgets(&widget->layout, widget->value, widget->caption, widget->focus, shell->text_size);
        return;
    }
    if (state->page == TIMER) {
        uint32_t remaining, duration;
        bool running, writable;
        if (events && events->info(&remaining, &duration, &running, &writable))
            ui_timer(remaining, duration, running | (writable << 1) | (shell->event_error << 2), shell->text_size);
        else ui_timer(0, 0, 0, shell->text_size);
        return;
    }
    if (state->page == SETTINGS) {
        ui_settings(state->selection, shell->text_size, shell->theme, shell->display_error);
        return;
    }
    if (state->page == NOTES) {
        unsigned end = (unsigned)strlen(state->note);
        screen_edit(shell, state->note, end, end);
        return;
    }
    const Platform *p = shell->platform;
    char heap[24];
    if (state->page == STATUS)
        snprintf(heap, sizeof heap, "%lu B", (unsigned long)p->free_heap());
    ui_system(state->page, state->selection, shell->text_size, tasc_identity(),
              state->storage, state->page == STATUS ? heap : p->version, p->target);
}

void screen_draw(const Shell *shell)
{
    draw_page(shell);
    unsigned page = shell->core.page;
    if (page == HOME || page == STATUS || page == ABOUT || page == DEVICE) {
        if (shell->platform->load_organizer) {
            uint8_t stamp[17] = {0};
            if (org_due() && tasc_stamp(org_stamp(), stamp))
                ui_reminder(org_title(), (const char *)stamp, shell->text_size);
        } else calendar_banner(&shell->calendar, shell->text_size);
    }
    else if (shell->calendar.due && (page == TIMER || page == SETTINGS || page == POWER || page == CLOCK_PAGE ||
             (page == CALENDAR && org_page() != ORG_INBOX)))
        ui_pending(shell->text_size, 1);
}

void screen_dump(void (*line)(const char *text))
{
    static const char digits[] = "0123456789abcdef";
    char row[STRIDE * 2 + 1];
    row[STRIDE * 2] = '\0';
    // UART always sends full snapshots. Stream one scanline at a time so a
    // maximum-size app can be staged while the previous VM remains resident.
    uint8_t output[STRIDE];
    Panel panel = { .width = WIDTH, .height = 1, .bits = 1, .pitch_um = BOARD_PITCH_UM,
                    .ink = !dark, .paper = dark, .buffer = output, .capacity = sizeof output };
    line("FRAME 240 320");
    for (int y = 0; y < HEIGHT; ++y) {
        if (panel_present(&panel, pixels[y], STRIDE, WIDTH, 1, true) != PANEL_FULL) {
            line("PANEL ERROR");
            break;
        }
        for (int i = 0; i < STRIDE; ++i) {
            uint8_t byte = output[i];
            row[2 * i] = digits[byte >> 4];
            row[2 * i + 1] = digits[byte & 15];
        }
        line(row);
    }
    line("END FRAME");
}
