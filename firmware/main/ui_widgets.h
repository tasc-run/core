// SPDX-License-Identifier: MPL-2.0
#pragma once
#include "ui.h"

// Logical panel pixels. Components borrow strings only for the current draw.
typedef struct { int x, y, w, h; } UiRect;
typedef struct {
    uint16_t size, pitch, rows, header, top, footer, button, radius, menu_top, menu_height, menu_step;
    Face body, title, caption;
} Layout;
typedef enum { UI_LEFT, UI_CENTER, UI_RIGHT } UiAlign;
typedef enum { UI_PREV, UI_NEXT } UiIcon;

const Layout *ui_begin(unsigned size);
UiRect ui_stack(UiRect area, int count, int gap, int index);
UiRect ui_grid(UiRect area, int columns, int rows, int gap, int index);
void ui_text(UiRect box, const char *text, Face face, UiAlign align, bool ink);
void ui_icon(const Layout *layout, int x, int center, UiIcon icon, bool ink);
void ui_button(const Layout *layout, UiRect box, const char *name, bool primary, bool enabled);
void ui_list(const Layout *layout, UiRect area, const char *const *items, int count, unsigned focus);
void ui_select(const Layout *layout, UiRect box, const char *name, const char *value, bool focused);
void ui_toggle(const Layout *layout, UiRect box, const char *name, bool on,
               const char *on_label, const char *off_label, bool focused);
void ui_dialog(const Layout *layout, UiRect box, const char *title, const char *message);
void ui_progress(UiRect box, unsigned value, unsigned maximum);
unsigned ui_input_field(const Layout *layout, const char *text, unsigned start, unsigned end, unsigned flags);
