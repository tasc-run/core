// SPDX-License-Identifier: MPL-2.0
#include "ui_widgets.h"
#include "ui_contract.h"
#include "wordmark.h"
#include <stddef.h>

uint8_t pixels[HEIGHT][STRIDE];

static void rectangle(int x, int y, int width, int height, bool ink)
{
    for (int j = y < 0 ? 0 : y; j < y + height && j < HEIGHT; ++j) {
        for (int i = x < 0 ? 0 : x; i < x + width && i < WIDTH; ++i) {
            uint8_t mask = 0x80u >> (i % 8);
            if (ink) pixels[j][i / 8] |= mask;
            else pixels[j][i / 8] &= (uint8_t)~mask;
        }
    }
}

static uint32_t note_next(const char **cursor)
{
    const unsigned char *p = (const unsigned char *)*cursor;
    uint32_t c = *p++;
    if (c >= 0x80) {
        if (c < 0xc2 || c > 0xf4) return UINT32_MAX;
        unsigned count = c < 0xe0 ? 1 : c < 0xf0 ? 2 : 3;
        c &= 0x3fu >> count;
        for (unsigned i = 0; i < count; ++i) {
            if ((*p & 0xc0) != 0x80) return UINT32_MAX;
            c = (c << 6) | (*p++ & 0x3f);
        }
        if ((count == 2 && c < 0x800) || (count == 3 && c < 0x10000) ||
            (c >= 0xd800 && c <= 0xdfff) || c > 0x10ffff) return UINT32_MAX;
    }
    *cursor = (const char *)p;
    return c;
}

typedef struct {
    uint16_t offset;
    uint8_t advance;
    int8_t top;
    uint8_t height;
} Glyph;
#include "../fonts/glyphs.h"

// GDEQ031T10 portrait, 0.196 mm pitch. Keep one physical pixel per source bit.
enum { MAX_ROWS = 11, TEXT_WIDTH = 216 };
static const Glyph *font_glyph(uint32_t c, Face face)
{
    unsigned first = face * BODY_COUNT;
    if (c == 160) c = ' ';
    if (c >= 32 && c <= 126)
        return &glyphs[first + c - 32];
    if (face == TITLE) return &glyphs[first + ('?' - 32)];
    for (unsigned i = 0; i < sizeof extra / sizeof extra[0]; i++)
        if (c == extra[i]) return &glyphs[first + ASCII_COUNT + i];
    return &glyphs[first + BODY_COUNT - 1];  // U+25A1, missing glyph
}

static void draw_glyph(int x, int baseline, const Glyph *g, bool ink)
{
    int bit = 0;
    for (int j = 0; j < g->height; j++) {
        for (int i = 0; i < g->advance; i++, bit++) {
            if (bitmap[g->offset + bit / 8] & (0x80u >> (bit % 8)))
                rectangle(x + i, baseline - g->top + j, 1, 1, ink);
        }
    }
}

static int measure(const char *text, Face face)
{
    int width = 0;
    while (*text) width += font_glyph(note_next(&text), face)->advance;
    return width;
}

static void label(int x, int y, const char *text, Face face, bool ink)
{
    int baseline = y + font_glyph('H', face)->top;
    while (*text) {
        const Glyph *g = font_glyph(note_next(&text), face);
        if (x + g->advance > WIDTH) return;
        draw_glyph(x, baseline, g, ink);
        x += g->advance;
    }
}

static int cap_height(Face face)
{
    return font_glyph('H', face)->top;
}

// Stack and Grid divide the remaining pixels after fixed gutters. Adjacent
// cells share the same integer boundary even when the division is uneven.
UiRect ui_stack(UiRect area, int count, int gap, int index)
{
    if (count < 1 || count > area.h || gap < 0 || gap > area.h ||
        index < 0 || index >= count) return (UiRect){0};
    int used = area.h - (count - 1) * gap;
    if (used < count) return (UiRect){0};
    int start = index * used / count;
    return (UiRect){area.x, area.y + index * gap + start, area.w, (index + 1) * used / count - start};
}

UiRect ui_grid(UiRect area, int columns, int rows, int gap, int index)
{
    if (columns < 1 || columns > area.w || index < 0) return (UiRect){0};
    UiRect row = ui_stack(area, rows, gap, index / columns);
    UiRect col = ui_stack((UiRect){0, area.x, 1, area.w}, columns, gap, index % columns);
    if (!row.h || !col.h) return (UiRect){0};
    return (UiRect){col.y, row.y, col.h, row.h};
}

void ui_text(UiRect box, const char *text, Face face, UiAlign align, bool ink)
{
    int width = measure(text, face), height = cap_height(face);
    if (width > box.w || height > box.h) return;
    int pad = box.w - width;
    int x = box.x + (align == UI_RIGHT ? pad : align == UI_CENTER ? pad / 2 : 0);
    label(x, box.y + (box.h - height) / 2, text, face, ink);
}

void ui_icon(const Layout *layout, int x, int center, UiIcon icon, bool ink)
{
    for (int j = 0; j < layout->radius - 1; j++) {
        int col = icon == UI_PREV ? x + j : x - j;
        rectangle(col, center - UI_ICON_STROKE / 2 - j, UI_ICON_STROKE, UI_ICON_STROKE, ink);
        rectangle(col, center - UI_ICON_STROKE / 2 + j, UI_ICON_STROKE, UI_ICON_STROKE, ink);
    }
}

void ui_progress(UiRect box, unsigned value, unsigned maximum)
{
    if (!maximum || maximum > UINT16_MAX || box.w < 1 || box.h < 1) return;
    if (value > maximum) value = maximum;
    rectangle(box.x, box.y + box.h / 2, box.w, UI_CONTROL_STROKE, true);
    rectangle(box.x, box.y, box.w * value / maximum, box.h, true);
}

static void navigation(const Layout *layout)
{
    const int center = layout->header / 2, radius = layout->radius;
    const int left = 24 - radius, right = 216 + radius, roof = center - radius - 1;
    rectangle(left + 1, center - 1, 2 * radius, 2, true);
    for (int i = 0; i < radius; i++) {
        rectangle(left + i, center - 1 - i, 3, 2, true);
        rectangle(left + i, center - 1 + i, 3, 2, true);
        rectangle(215 - i, roof + i, 3, 2, true);
        rectangle(215 + i, roof + i, 3, 2, true);
    }
    int bottom = center + radius - 1;
    rectangle(216 - radius, center - 1, 2, radius + 1, true);
    rectangle(right - 1, center - 1, 2, radius + 1, true);
    rectangle(216 - radius, bottom, radius - 1, 2, true);
    rectangle(218, bottom, radius - 1, 2, true);
    rectangle(213, center + 1, 2, radius - 2, true);
    rectangle(218, center + 1, 2, radius - 2, true);
    rectangle(213, center + 1, 7, 2, true);
}

static void toolbar(const Layout *layout, const char *name, bool controls)
{
    if (controls) navigation(layout);
    Face title = controls && measure(name, layout->title) > 144 ? layout->body : layout->title;
    label((WIDTH - measure(name, title)) / 2, (layout->header - cap_height(title)) / 2, name, title, true);
    rectangle(12, layout->header - 1, TEXT_WIDTH, 1, true);
}

void ui_button(const Layout *layout, UiRect box, const char *name, bool primary, bool enabled)
{
    Face face = layout->body;
    int stroke = UI_CONTROL_STROKE + (enabled && layout->size >= 15);
    int x = box.x, width = box.w, y = box.y, height = box.h;
    for (int row = 0; row < height; row++) {
        int d = row < height / 2 ? row : height - 1 - row;
        int inset = d == 0 ? UI_CONTROL_RADIUS : d == 1 ? UI_CONTROL_RADIUS / 2 : 0;
        if ((primary && enabled) || d < stroke) {
            rectangle(x + inset, y + row, width - 2 * inset, 1, true);
        } else {
            rectangle(x + inset, y + row, stroke, 1, true);
            rectangle(x + width - inset - stroke, y + row, stroke, 1, true);
        }
    }
    if (measure(name, face) > box.w - 6) face = MINI;
    ui_text(box, name, face, UI_CENTER, !(primary && enabled));
}

static void status(unsigned bytes, unsigned flags, const Layout *layout)
{
    bool writable = flags & UI_WRITABLE, dirty = flags & UI_DIRTY;
    const char *message = flags & UI_UNAVAILABLE ? "No storage" : !writable ? "Read only" :
                          dirty ? (bytes ? "Unsaved" : "Use Clear") : bytes ? "Saved" : "Empty";
    char counter[] = "   /512";
    unsigned count = bytes;
    int pos = 3;
    do {
        counter[--pos] = (char)('0' + count % 10);
        count /= 10;
    } while (count && pos);
    Face face = layout->caption;
    int top = (layout->button + layout->footer - cap_height(face)) / 2;
    rectangle(12, layout->footer, TEXT_WIDTH, 1, true);
    label(12, top, message, face, true);
    label(228 - measure(counter + pos, face), top, counter + pos, face, true);
    ui_button(layout, (UiRect){12, layout->button, 130, 310 - layout->button}, "Save", true, writable && dirty && bytes);
    ui_button(layout, (UiRect){150, layout->button, 78, 310 - layout->button}, "Clear", false, writable && (bytes || dirty));
}

// Wrap at a space when possible. A single long word splits at a scalar boundary.
static const char *next_line(const char *p, Face face)
{
    const char *last_space = NULL;
    int width = 0;
    while (*p) {
        const char *before = p;
        uint32_t c = note_next(&p);
        if (c == '\n' || c == UINT32_MAX) return p;
        width += font_glyph(c, face)->advance;
        if (width > TEXT_WIDTH) return last_space ? last_space : before;
        if (c == ' ') last_space = p;
    }
    return NULL;
}

static const Layout *layout_for(unsigned size)
{
    for (unsigned i = 0; i < sizeof layouts / sizeof layouts[0]; i++)
        if (layouts[i].size == size) return &layouts[i];
    return &layouts[2];
}

const Layout *ui_begin(unsigned size)
{
    for (int i = 0; i < HEIGHT; ++i)
        for (int j = 0; j < STRIDE; ++j) pixels[i][j] = 0;
    return layout_for(size);
}

static void system_footer(const Layout *layout, const char *left, const char *right)
{
    Face face = layout->caption;
    int y = HEIGHT - layout->header;
    rectangle(12, y, TEXT_WIDTH, 1, true);
    int top = y + (layout->header - cap_height(face)) / 2;
    label(12, top, left, face, true);
    label(228 - measure(right, face), top, right, face, true);
}

static UiRect menu_row(const Layout *layout, int index)
{
    int gap = layout->menu_step - layout->menu_height;
    UiRect area = {12, layout->menu_top, TEXT_WIDTH, 3 * layout->menu_step + layout->menu_height};
    return ui_stack(area, 4, gap, index);
}

static void row_frame(UiRect box, bool focused)
{
    rectangle(box.x, box.y, box.w, box.h, true);
    if (!focused) rectangle(box.x + 1, box.y + 1, box.w - 2, box.h - 2, false);
}

static UiRect padded(UiRect box, int inset)
{
    return (UiRect){box.x + inset, box.y, box.w - 2 * inset, box.h};
}

static void link_row(const Layout *layout, UiRect box, const char *name, bool focused)
{
    ui_text(padded(box, UI_ROW_INSET), name, layout->body, UI_LEFT, !focused);
    ui_icon(layout, box.x + box.w - UI_CHEVRON_INSET, box.y + box.h / 2, UI_NEXT, !focused);
}

void ui_list(const Layout *layout, UiRect area, const char *const *items, int count, unsigned focus)
{
    if (count < 1 || count > area.h) return;
    for (int i = 0; i < count; ++i) {
        UiRect row = ui_stack(area, count, 0, i);
        bool selected = (unsigned)i == focus;
        if (selected) rectangle(row.x, row.y, row.w, row.h, true);
        link_row(layout, row, items[i], selected);
    }
}

void ui_select(const Layout *layout, UiRect box, const char *name, const char *value, bool focused)
{
    row_frame(box, focused);
    UiRect title = padded(box, UI_ROW_INSET);
    title.w = 68;
    ui_text(title, name, layout->body, UI_LEFT, !focused);
    int left = box.x + 87, right = box.x + box.w - UI_CHEVRON_INSET;
    ui_icon(layout, left, box.y + box.h / 2, UI_PREV, !focused);
    ui_icon(layout, right, box.y + box.h / 2, UI_NEXT, !focused);
    ui_text((UiRect){left + UI_ROW_INSET, box.y, right - left - 2 * UI_ROW_INSET + UI_ICON_STROKE, box.h}, value, layout->body, UI_CENTER, !focused);
}

void ui_toggle(const Layout *layout, UiRect box, const char *name, bool on,
               const char *on_label, const char *off_label, bool focused)
{
    row_frame(box, focused);
    UiRect inner = padded(box, UI_ROW_INSET);
    const char *value = on ? on_label : off_label;
    ui_text(inner, value, layout->caption, UI_RIGHT, !focused);
    inner.w -= measure(value, layout->caption) + UI_TOGGLE_GAP;
    ui_text(inner, name, layout->body, UI_LEFT, !focused);
}

void ui_dialog(const Layout *layout, UiRect box, const char *title, const char *message)
{
    row_frame(box, false);
    ui_text(ui_stack(box, 2, 0, 0), title, layout->title, UI_CENTER, true);
    ui_text(ui_stack(box, 2, 0, 1), message, layout->caption, UI_CENTER, true);
}

void ui_widgets(const WidgetLayout *keys, const char *value, const char *caption, unsigned focus, unsigned size)
{
    const Layout *layout = ui_begin(size);
    if (!keys || !keys->columns || keys->columns > 4 || !keys->count ||
        keys->count > 5 * keys->columns || keys->count % keys->columns) return;
    Face title = layout->title;
    if (measure(keys->title, title) <= 144) toolbar(layout, keys->title, true);
    else {
        navigation(layout);
        ui_text((UiRect){45, 0, 150, layout->header}, keys->title, layout->caption, UI_CENTER, true);
        rectangle(12, layout->header - 1, TEXT_WIDTH, 1, true);
    }
    ui_text((UiRect){12, layout->header + 2, TEXT_WIDTH, 20}, caption, layout->caption, UI_RIGHT, true);
    Face value_face = measure(value, title) > TEXT_WIDTH ? layout->body : title;
    ui_text((UiRect){12, layout->header + 21, TEXT_WIDTH, 28}, value, value_face, UI_RIGHT, true);
    int top = layout->header + 52;
    UiRect area = {10, top, 220, 314 - top};
    for (unsigned i = 0; i < keys->count; i++) {
        const WidgetKey *key = &keys->keys[i];
        UiRect box = ui_grid(area, keys->columns, keys->count / keys->columns, 0, i);
        box.x += 2; box.y += 2; box.w -= 4; box.h -= 4;
        ui_button(layout, box, key->label, key->primary, true);
        if (focus == i) {
            rectangle(box.x + 5, box.y + box.h - 6, box.w - 10, 2, !key->primary);
            rectangle(box.x + 5, box.y + 4, box.w - 10, 2, !key->primary);
        }
    }
}

static bool italian;
void ui_language(unsigned it) { italian = it != 0; }

void ui_sheet(const char *lines, unsigned size)
{
    const Layout *layout = ui_begin(size);
    navigation(layout);
    Face head = measure(lines, layout->title) <= 144 ? layout->title : MINI;
    ui_text((UiRect){44, 0, 152, layout->header}, lines, head, UI_CENTER, true);
    rectangle(12, layout->header-1, TEXT_WIDTH, 1, true);
    for (unsigned n = 1; n <= 8; ++n) {
        const char *line = lines + n * 64;
        bool active = line[0] == '>' && line[1] == ' ';
        Face face = n == 8 ? layout->caption : layout->body;
        if (measure(line, face) > TEXT_WIDTH) face = MINI;
        UiRect box = {12, 50 + 27 * ((int)n-1), TEXT_WIDTH, 26};
        if (active) rectangle(8, box.y, TEXT_WIDTH+8, box.h, true);
        ui_text(box, line, face, UI_LEFT, !active);
    }
    for (unsigned i = 0; i < 3; ++i) {
        const char *key = lines + 64 * (9 + i);
        if (!*key) continue;
        UiRect cell = {3 + (int)i*79, 271, 76, 43};
        ui_button(layout, cell, key, i == 1, true);
    }
}

static void launcher(const Layout *layout, unsigned selection, const char *app)
{
    const char *names[] = {italian ? "Stato" : "Status", italian ? "Info" : "About",
        italian ? "Note" : "Notes", italian ? "Impostazioni" : "Settings", app ? app : "Timer",
        italian ? "Agenda" : "Organizer"};
    static const char *positions[] = {"1 / 6", "2 / 6", "3 / 6", "4 / 6", "5 / 6", "6 / 6"};
    enum { count = sizeof names / sizeof names[0] };
    if (selection >= count) selection = 0;
    int height = (HEIGHT - 2 * layout->header) / count;
    if (height > layout->menu_height) height = layout->menu_height;
    toolbar(layout, "Home", false);
    UiRect area = {12, (HEIGHT - count * height) / 2, TEXT_WIDTH, count * height};
    ui_list(layout, area, names, count, selection);
    system_footer(layout, "System", positions[selection]);
}

void ui_launcher(unsigned selection, unsigned size, const char *app)
{
    launcher(ui_begin(size), selection, app);
}

static void calendar_button(const Layout *layout, int index, const char *name, bool primary)
{
    UiRect cell = ui_grid((UiRect){0, 240, WIDTH, 76}, 3, 2, 0, index);
    cell.y += 2;
    cell.h -= 4;
    ui_button(layout, padded(cell, 2), name, primary, true);
}

static void calendar_field(UiRect box, const char *text, Face face, bool active)
{
    if (active) rectangle(box.x, box.y, box.w, box.h, true);
    ui_text(box, text, face, UI_CENTER, !active);
}

static const char *calendar_time(const char *stamp)
{
    while (*stamp && *stamp != ' ') ++stamp;
    return *stamp ? stamp + 1 : stamp;
}

static void calendar_date(const char *stamp, char date[11])
{
    unsigned i = 0;
    while (i < 10 && stamp[i] && stamp[i] != ' ') {
        date[i] = stamp[i];
        ++i;
    }
    date[i] = 0;
}

void ui_calendar(const char *now, const char *stamp, const char *title, const char *hint,
                 unsigned mode, unsigned lead, unsigned size)
{
    static const char *steps[] = {"Appointment", "Title", "Date  YYYY-MM-DD", "Time  HH:MM",
                                  "Reminder", "Delete event?"};
    if (mode >= sizeof steps / sizeof steps[0]) mode = 0;
    const Layout *layout = ui_begin(size);
    toolbar(layout, "Calendar", true);
    UiRect clock = {12, layout->header, TEXT_WIDTH, 30};
    ui_text(clock, "Now", layout->caption, UI_LEFT, true);
    ui_text(clock, *now ? now : "Clock not set", layout->caption, UI_RIGHT, true);
    rectangle(12, clock.y + clock.h, TEXT_WIDTH, 1, true);

    bool empty = !mode && !*stamp;
    bool due = (lead & 512) != 0;
    UiRect content = {12, clock.y + clock.h + 3, TEXT_WIDTH, 236 - clock.y - clock.h};
    if (empty) {
        ui_dialog(layout, (UiRect){12, 104, TEXT_WIDTH, 78}, "No events", "Choose New to start");
    } else {
        char date[11];
        calendar_date(stamp, date);
        const char *time = calendar_time(stamp);
        unsigned minutes = lead & 255;
        const char *alarm = due ? "Due" : (lead & 256) ? "Acknowledged" :
            minutes == 255 ? "Reminder off" : minutes == 60 ? "1 hour before" :
            minutes == 10 ? "10 min before" : "At start";
        ui_text(ui_stack(content, 5, 0, 0), steps[mode], layout->caption, UI_CENTER, true);
        calendar_field(ui_stack(content, 5, 0, 1), *title ? title : "_",
                       mode == 1 ? layout->body : layout->title, mode == 1);
        UiRect when = ui_stack(content, 5, 0, 2);
        calendar_field((UiRect){12, when.y, 134, when.h}, *date ? date : "YYYY-MM-DD", layout->body, mode == 2);
        calendar_field((UiRect){152, when.y, 76, when.h}, *time ? time : "HH:MM", layout->body, mode == 3);
        calendar_field(ui_stack(content, 5, 0, 3), alarm, layout->body, mode == 4 || due);
    }
    ui_text(ui_stack(content, 5, 0, 4), hint, layout->caption, UI_CENTER, true);
    if (!mode) {
        calendar_button(layout, 1, "New", true);
        if (empty) return;
        calendar_button(layout, 0, "<", false);
        calendar_button(layout, 2, ">", false);
        calendar_button(layout, 3, "Edit", false);
        calendar_button(layout, 4, "Del", false);
        if (due) calendar_button(layout, 5, "Ack", true);
    } else {
        if (mode <= 3) calendar_button(layout, 0, "Bk", false);
        if (mode == 4) {
            calendar_button(layout, 0, "<", false);
            calendar_button(layout, 2, ">", false);
        }
        calendar_button(layout, 3, "Back", false);
        calendar_button(layout, 4, mode == 5 ? "Del" : mode == 4 ? "Save" : "Next", true);
        calendar_button(layout, 5, "Cancel", false);
    }
}

// An unobtrusive bell between the title and Home keeps editing controls usable.
void ui_pending(unsigned size, unsigned due)
{
    int y = layout_for(size)->header / 2 - 6;
    rectangle(196, y, 10, 12, false);
    if (!due) return;
    rectangle(200, y, 2, 1, true);
    rectangle(198, y + 1, 6, 2, true);
    rectangle(197, y + 3, 8, 5, true);
    rectangle(196, y + 8, 10, 1, true);
    rectangle(200, y + 10, 2, 2, true);
}

void ui_reminder(const char *title, const char *stamp, unsigned size)
{
    const Layout *layout = layout_for(size);
    rectangle(0, HEIGHT - 48, WIDTH, 48, true);
    // Bound a UTF-8 preview by actual cell width and keep complete code points.
    char preview[84];
    int width = 0;
    const char *end = title;
    while (*end) {
        const char *start = end;
        width += font_glyph(note_next(&end), layout->body)->advance;
        if (width > TEXT_WIDTH || end-title > 79) { end = start; break; }
    }
    unsigned n = (unsigned)(end-title);
    for (unsigned i = 0; i < n; ++i) preview[i] = title[i];
    preview[n] = 0;
    ui_text((UiRect){12, HEIGHT - 48, TEXT_WIDTH, 24}, preview, layout->body, UI_LEFT, false);
    ui_text((UiRect){12, HEIGHT - 24, 60, 24}, calendar_time(stamp), layout->caption, UI_LEFT, false);
    ui_text((UiRect){142, HEIGHT - 24, 86, 24}, "Open >", layout->caption, UI_RIGHT, false);
}

unsigned ui_adjust(unsigned action, unsigned value)
{
    const unsigned count = sizeof layouts / sizeof layouts[0];
    if (action == THEME_PREV) return value == UI_SYSTEM ? UI_DARK : value - 1;
    if (action == THEME_NEXT) return value == UI_DARK ? UI_SYSTEM : value + 1;
    for (unsigned i = 0; i < count; i++) {
        if (layouts[i].size != value) continue;
        if (action == TEXT_PREV) return layouts[i ? i - 1 : count - 1].size;
        if (action == TEXT_NEXT) return layouts[i + 1 == count ? 0 : i + 1].size;
    }
    return value;
}

void ui_settings(unsigned selection, unsigned size, unsigned theme, bool error)
{
    const Layout *layout = ui_begin(size);
    const char *scale = layout->size == 12 ? "12 px" : layout->size == 14 ? "14 px" :
                        layout->size == 17 ? "17 px" : "15 px";
    const char *palette = theme == UI_DARK ? "Dark" : theme == UI_LIGHT ? "Light" : "System";
    toolbar(layout, italian ? "Impostazioni" : "Settings", true);
    UiRect list = {12, 54, TEXT_WIDTH, 214};
    ui_select(layout, ui_stack(list, 6, 2, 0), italian ? "Corpo" : "Size", scale, selection == 0);
    ui_select(layout, ui_stack(list, 6, 2, 1), italian ? "Tema" : "Theme", palette, selection == 1);
    const char *names[] = {italian ? "Dispositivo" : "Device", italian ? "Energia" : "Power",
        italian ? "Data e ora" : "Date & time", italian ? "Preferenze" : "Preferences"};
    for (unsigned i = 2; i < 6; ++i) {
        UiRect row = ui_stack(list, 6, 2, i);
        row_frame(row, selection == i);
        link_row(layout, row, names[i - 2], selection == i);
    }
    if (selection == 4 && !error) system_footer(layout, "Clock", "Save to apply");
    else system_footer(layout, "Display", error ? "Not saved" : "Auto-save");
}

void ui_clock(const char *stamp, const char *zone, const char *hint, unsigned mode,
              unsigned automatic, unsigned size)
{
    const Layout *layout = ui_begin(size);
    toolbar(layout, "Date & time", true);
    UiRect fields = {12, 62, TEXT_WIDTH, 156};
    ui_toggle(layout, ui_stack(fields, 4, 4, 0), "Source", automatic, "GPS auto", "Manual", mode == 0);
    UiRect offset = ui_stack(fields, 4, 4, 1);
    row_frame(offset, mode == 1);
    ui_icon(layout, offset.x + UI_CHEVRON_INSET, 120, UI_PREV, mode != 1);
    ui_icon(layout, offset.x + offset.w - UI_CHEVRON_INSET, 120, UI_NEXT, mode != 1);
    ui_text(offset, zone, layout->body, UI_CENTER, mode != 1);

    char date[11];
    calendar_date(stamp, date);
    const char *time = calendar_time(stamp);
    for (unsigned i = 2; i <= 3; ++i) {
        UiRect row = ui_stack(fields, 4, 4, i);
        bool focus = !automatic && mode == i;
        if (!automatic) row_frame(row, focus);
        UiRect box = padded(row, UI_ROW_INSET);
        const char *value = i == 2 ? (*date ? date : "YYYY-MM-DD") : (*time ? time : "HH:MM");
        ui_text(box, i == 2 ? "Date" : "Time", layout->caption, UI_LEFT, !focus);
        ui_text(box, value, layout->body, UI_RIGHT, !focus);
    }
    ui_text((UiRect){12, 220, TEXT_WIDTH, 38}, hint, layout->caption, UI_CENTER, true);
    UiRect actions = {0, 258, WIDTH, 53};
    ui_button(layout, padded(ui_grid(actions, 3, 1, 0, 0), 2), "Cancel", false, true);
    if (!automatic && (mode == 2 || mode == 3))
        ui_button(layout, padded(ui_grid(actions, 3, 1, 0, 1), 2), "Bk", false, true);
    ui_button(layout, padded(ui_grid(actions, 3, 1, 0, 2), 2), "Save", mode == 4, true);
}

typedef struct {
    const char *name;
    uint32_t bit;
} FeatureRow;

void ui_device(unsigned selection, unsigned size, uint32_t supported, uint32_t ready, uint32_t enabled)
{
    static const struct {
        const char *name, *detail;
        FeatureRow rows[6];
    } pages[] = {
        { "Display", BOARD_TECHNOLOGY " 240x320", {
            {"Display", FEATURE_DISPLAY}, {"E-paper", FEATURE_EPAPER}, {"Mono", FEATURE_MONOCHROME},
            {"Grayscale", FEATURE_GRAYSCALE}, {"Color", FEATURE_COLOR}, {"Partial", FEATURE_PARTIAL_REFRESH}
        }},
        { "Input", BOARD_TOUCH, {
            {"Keyboard", FEATURE_KEYBOARD}, {"Touch", FEATURE_TOUCH},
            {"Buttons", FEATURE_BUTTONS}, {"Trackball", FEATURE_TRACKBALL}
        }},
        { "Services", BOARD_CPU, {
            {"Storage", FEATURE_STORAGE}, {"Clock", FEATURE_CLOCK}, {"Timer", FEATURE_TIMER},
            {"Protected", FEATURE_STORAGE_PROTECTED}
        }},
        { "Sensors", "Readings", {
            {"Battery", FEATURE_BATTERY}, {"GNSS", FEATURE_GNSS}, {"IMU", FEATURE_IMU}
        }},
        { "Radios", "Links", {
            {"Wi-Fi", FEATURE_WIFI}, {"Bluetooth", FEATURE_BLUETOOTH}, {"LoRa", FEATURE_LORA}
        }}
    };
    if (selection >= sizeof pages / sizeof pages[0]) selection = 0;
    const Layout *layout = ui_begin(size);
    toolbar(layout, pages[selection].name, true);
    char position[] = "1 / 5";
    position[0] += selection;
    UiRect heading = {12, layout->header, TEXT_WIDTH, layout->header - 6};
    ui_text(heading, pages[selection].detail, layout->caption, UI_LEFT, true);
    ui_text(heading, position, layout->caption, UI_RIGHT, true);
    int top = heading.y + heading.h;
    rectangle(12, top, TEXT_WIDTH, 1, true);
    const FeatureRow *features = pages[selection].rows;
    int count = 0;
    while (count < 6 && features[count].bit) ++count;
    UiRect area = {12, top + 2, TEXT_WIDTH, layout->button - top - 8};
    for (int i = 0; i < count; ++i) {
        uint32_t bit = features[i].bit;
        const char *value = !(supported & bit) ? "Unsupported" : !(ready & bit) ? "Not ready" :
                            !(enabled & bit) ? "Blocked" : "Ready";
        UiRect row = ui_stack(area, count, 0, i);
        ui_text(row, features[i].name, layout->caption, UI_LEFT, true);
        ui_text(row, value, layout->caption, UI_RIGHT, true);
    }
    UiRect actions = {12, layout->button, TEXT_WIDTH, 310 - layout->button};
    ui_button(layout, ui_grid(actions, 2, 1, 8, 0), "Prev", false, true);
    ui_button(layout, ui_grid(actions, 2, 1, 8, 1), "Next", true, true);
}

void ui_power(unsigned selection, unsigned size, unsigned flags, unsigned battery)
{
    const Layout *layout = ui_begin(size);
    toolbar(layout, "Power", true);
    UiRect row = menu_row(layout, 0);
    const char *value = "Unknown";
    char percent[] = "000%";
    if (battery <= 100) {
        percent[0] += battery / 100;
        percent[1] += battery / 10 % 10;
        percent[2] += battery % 10;
        value = percent + (battery == 100 ? 0 : battery >= 10 ? 1 : 2);
        ui_progress((UiRect){row.x, row.y + row.h - 8, row.w, UI_PROGRESS_HEIGHT}, battery, 100);
    }
    row.h -= 8;
    ui_text(row, battery <= 100 && (flags & POWER_CHARGING) ? "Charging" : "Battery", layout->body, UI_LEFT, true);
    ui_text(row, value, layout->body, UI_RIGHT, true);
    ui_toggle(layout, menu_row(layout, 1), "Battery saver", flags & POWER_SAVER, "On", "Off", selection == 0);
    ui_toggle(layout, menu_row(layout, 2), "Sensors", flags & POWER_BLOCK_SENSORS, "Block", "Allow", selection == 1);
    UiRect sleep = menu_row(layout, 3);
    row_frame(sleep, selection == 2);
    link_row(layout, sleep, "Sleep now", selection == 2);
    const char *mode = flags & UI_POWER_ERROR ? "Not saved" : flags & POWER_SAVER ? "Saver on" :
                       flags & POWER_SAVING ? "Auto saver" : "Normal";
    system_footer(layout, flags & POWER_SENSORS_BLOCKED ? "Sensors off" : "Policy", mode);
}

void ui_sleep(unsigned size)
{
    const Layout *layout = ui_begin(size);
    int height = 2 * layout->header;
    UiRect box = {12, (HEIGHT - height) / 2, TEXT_WIDTH, height};
    ui_dialog(layout, box, "Asleep", "Tap or press a key");
}

static void field(const Layout *layout, int row, const char *name, const char *value)
{
    int center = HEIGHT / 2 + (row - 1) * (layout->menu_height + 8);
    int gap = (layout->pitch - cap_height(layout->body)) / 2;
    label(12, center - gap - cap_height(layout->caption), name, layout->caption, true);
    label(12, center + gap, value, layout->body, true);
}

void ui_system(Page page, unsigned selection, unsigned size, unsigned identity,
               bool storage, const char *detail, const char *target)
{
    const Layout *layout = ui_begin(size);
    switch (page) {
    case SPLASH:
        for (int y = 0; y < 41; ++y)
            for (int i = 0; i < 14; ++i) pixels[139 + y][8 + i] = wordmark[y][i];
        return;
    case HOME:
        launcher(layout, selection, NULL);
        return;
    case STATUS:
        toolbar(layout, "Status", true);
        field(layout, 0, "Core", identity == CORE_RUST ? "Rust" : "TinyGo");
        field(layout, 1, target ? "Heap free" : "Runtime", target ? detail : "WebAssembly");
        field(layout, 2, target ? "Storage" : "Browser storage", storage ? "Ready" : "Unavailable");
        break;
    case ABOUT:
        toolbar(layout, "About", true);
        field(layout, 0, "System", "Tasc");
        field(layout, 1, target ? "Firmware" : "Runtime", target ? detail : "WebAssembly");
        field(layout, 2, "Model", BOARD_MODEL);
        break;
    default:
        return;
    }
    system_footer(layout, page == ABOUT ? BOARD_TECHNOLOGY : "Display", page == ABOUT ? "B/W touch" : "240 x 320");
}

// The guest owns the countdown. Only bounded view values cross into this renderer.
void ui_timer(unsigned remaining, unsigned duration, unsigned flags, unsigned size)
{
    const Layout *layout = ui_begin(size);
    toolbar(layout, "Timer", true);
    if (!duration || duration > 3600 || remaining > duration) {
        field(layout, 1, "Not installed", "Open App Manager");
        system_footer(layout, "Timer", "Unavailable");
        return;
    }
    bool running = flags & 1;
    const char *status = !remaining ? "Complete" : running ? "Running" :
                         remaining == duration ? "Ready" : "Paused";
    Face face = layout->body;
    label((WIDTH - measure(status, face)) / 2, 64, status, face, true);
    const char digits[] = {'0' + remaining / 600, '0' + (remaining / 60) % 10, ':',
                           '0' + (remaining % 60) / 10, '0' + remaining % 10, 0};
    // Scale the device's own bitmap by a whole number of pixels.
    int x = (WIDTH - 2 * measure(digits, layout->title)) / 2;
    for (unsigned i = 0; digits[i]; ++i) {
        const Glyph *g = font_glyph(digits[i], layout->title);
        for (int j = 0; j < g->height * g->advance; ++j) {
            if (bitmap[g->offset + j / 8] & (0x80u >> (j % 8)))
                rectangle(x + 2 * (j % g->advance), 130 + 2 * (j / g->advance - g->top), 2, 2, true);
        }
        x += 2 * g->advance;
    }
    ui_progress((UiRect){12, 148, TEXT_WIDTH, UI_PROGRESS_HEIGHT}, duration - remaining, duration);
    unsigned minutes = duration / 60;
    char preset[] = {'0' + minutes / 10, '0' + minutes % 10, ' ', 'm', 'i', 'n', 0};
    const char *value = preset + (minutes < 10);
    label((WIDTH - measure(value, face)) / 2, 184 - cap_height(face) / 2, value, face, true);
    if (!running) {
        label(27, 184 - cap_height(face) / 2, "<", face, true);
        label(201, 184 - cap_height(face) / 2, ">", face, true);
    }
    const char *access = flags & 4 ? "Not saved" : flags & 2 ? "Auto-save on" : "Auto-save off";
    rectangle(12, 211, TEXT_WIDTH, 1, true);
    label((WIDTH - measure(access, layout->caption)) / 2, 235 - cap_height(layout->caption) / 2,
          access, layout->caption, true);
    ui_button(layout, (UiRect){12, layout->button, 130, 310 - layout->button}, running ? "Pause" : !remaining ? "Again" : "Start", true, true);
    ui_button(layout, (UiRect){150, layout->button, 78, 310 - layout->button}, "Reset", false, true);
}

void ui_notes(const char *text, unsigned start, unsigned end, unsigned flags, unsigned size)
{
    const Layout *layout = ui_begin(size);
    toolbar(layout, "Notes", true);
    unsigned bytes = ui_input_field(layout, text, start, end, flags);
    status(bytes, flags, layout);
}

unsigned ui_input_field(const Layout *layout, const char *text, unsigned start, unsigned end, unsigned flags)
{
    Face face = layout->body;
    int pitch = layout->pitch, rows = layout->rows, baseline = layout->size;
    const char *lines[MAX_ROWS] = { text };
    const char *next = next_line(text, face);
    int line = 0;
    while (next && (unsigned)(next - text) <= end) {
        lines[++line % rows] = next;
        next = next_line(next, face);
    }
    const char *p = lines[line < rows ? 0 : (line + 1) % rows];
    if (p != text) rectangle(234, layout->top + 2, 2, 10, true);
    for (int row = 0; row < rows; row++) {
        int x = 12, y = layout->top + row * pitch;
        next = next_line(p, face);
        while (!next || p < next) {
            unsigned offset = (unsigned)(p - text);
            if (start == end && offset == end && (flags & UI_WRITABLE))
                rectangle(x - 1, y + 2, 1, pitch - 5, true);
            if (!*p) break;
            bool selected = offset >= start && offset < end;
            uint32_t c = note_next(&p);
            if (c == UINT32_MAX) return 0;
            const Glyph *g = font_glyph(c == '\n' ? ' ' : c, face);
            if (selected) rectangle(x, y, g->advance, pitch, true);
            if (c != '\n') draw_glyph(x, y + baseline, g, !selected);
            x += g->advance;
        }
        if (!next) break;
    }
    if (next) rectangle(234, layout->footer - 14, 2, 10, true);
    while (*p) ++p;
    return (unsigned)(p - text);
}

#ifdef __wasm__
static char input[768];
char *ui_input(void) { return input; }
uint8_t *ui_frame(void) { return pixels[0]; }
#endif
