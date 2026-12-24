// SPDX-License-Identifier: MPL-2.0
#include "screen.h"
#include "wordmark.h"
#include "ui.h"

#include <stdio.h>
#include <string.h>

void screen_edit(const Shell *shell, const char *text, unsigned start, unsigned end)
{
    unsigned flags = 0;
    if (!shell->core.storage) flags |= UI_UNAVAILABLE;
    else if (!shell->platform->can_write || shell->platform->can_write()) flags |= UI_WRITABLE;
    if (strcmp(text, shell->core.note)) flags |= UI_DIRTY;
    ui_notes(text, start, end, flags, shell->text_size);
}

static void logo(int byte_x, int y)
{
    for (int i = 0; i < 41; ++i) {
        memcpy(&pixels[y + i][byte_x], wordmark[i], sizeof wordmark[i]);
    }
}

void screen_draw(const Shell *shell)
{
    if (shell->core.page == NOTES) {
        unsigned end = (unsigned)strlen(shell->core.note);
        screen_edit(shell, shell->core.note, end, end);
        return;
    }
    memset(pixels, 0, sizeof pixels);
    if (shell->core.page == SPLASH) {
        logo(8, 139);
        return;
    }
    logo(2, 14);
    rectangle(16, 70, 208, 2, true);
    rectangle(16, 268, 208, 2, true);
    if (shell->core.page == HOME) {
        label(178, 34, "Home", BODY, true);
        static const char *names[] = {"Status", "About", "Notes"};
        for (unsigned i = 0; i < 3; ++i) {
            int y = 84 + 60 * i;
            bool selected = i == shell->core.selection;
            if (selected) rectangle(16, y, 208, 52, true);
            label(30, y + 17, names[i], TITLE, !selected);
            label(195, y + 17, ">", TITLE, !selected);
        }
        label(16, 287, "Up / Down    Open", BODY, true);
    } else {
        label(16, 287, "< Back", BODY, true);
        if (shell->core.page == STATUS) {
            char heap[24];
            snprintf(heap, sizeof heap, "%lu B", (unsigned long)shell->platform->free_heap());
            label(154, 34, "Status", BODY, true);
            label(16, 100, "Heap free", BODY, true);
            label(16, 127, heap, TITLE, true);
            label(16, 183, "Storage", BODY, true);
            label(16, 210, shell->core.storage ? "Ready" : "Unavailable", TITLE, true);
        } else {
            label(166, 34, "About", BODY, true);
            label(16, 100, "Firmware", BODY, true);
            label(16, 127, shell->platform->version, TITLE, true);
            label(16, 183, "Target", BODY, true);
            label(16, 210, shell->platform->target, TITLE, true);
        }
    }
}

void screen_dump(void (*line)(const char *text))
{
    static const char digits[] = "0123456789abcdef";
    char row[STRIDE * 2 + 1];
    row[STRIDE * 2] = '\0';
    line("FRAME 240 320");
    for (int y = 0; y < HEIGHT; ++y) {
        for (int i = 0; i < STRIDE; ++i) {
            row[2 * i] = digits[pixels[y][i] >> 4];
            row[2 * i + 1] = digits[pixels[y][i] & 15];
        }
        line(row);
    }
    line("END FRAME");
}
