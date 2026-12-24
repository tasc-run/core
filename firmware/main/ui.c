// SPDX-License-Identifier: MPL-2.0
#include "ui.h"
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
typedef struct {
    uint16_t size, pitch, rows, header, top, footer, button, radius, menu_top, menu_height, menu_step;
    uint16_t settings_top, settings_step;
    Face body, title, caption;
} Layout;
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
    Face title = layout->title;
    label((WIDTH - measure(name, title)) / 2, (layout->header - cap_height(title)) / 2, name, title, true);
    rectangle(12, layout->header - 1, TEXT_WIDTH, 1, true);
}

static void button(const Layout *layout, int x, int width, const char *name, bool primary, bool enabled)
{
    Face face = layout->body;
    int stroke = enabled && layout->size >= 15 ? 2 : 1;
    int y = layout->button, height = 310 - y;
    for (int row = 0; row < height; row++) {
        int d = row < height / 2 ? row : height - 1 - row;
        int inset = d == 0 ? 3 : d == 1 ? 1 : 0;
        if ((primary && enabled) || d < stroke) {
            rectangle(x + inset, y + row, width - 2 * inset, 1, true);
        } else {
            rectangle(x + inset, y + row, stroke, 1, true);
            rectangle(x + width - inset - stroke, y + row, stroke, 1, true);
        }
    }
    int top = y + (height - cap_height(face)) / 2;
    label(x + (width - measure(name, face)) / 2, top, name, face, !(primary && enabled));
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
    button(layout, 12, 130, "Save", true, writable && dirty && bytes);
    button(layout, 150, 78, "Clear", false, writable && (bytes || dirty));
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

static const Layout *begin_frame(unsigned size)
{
    for (int i = 0; i < HEIGHT; ++i)
        for (int j = 0; j < STRIDE; ++j) pixels[i][j] = 0;
    for (unsigned i = 0; i < sizeof layouts / sizeof layouts[0]; i++)
        if (layouts[i].size == size) return &layouts[i];
    return &layouts[2];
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

static void launcher(const Layout *layout, unsigned selection)
{
    static const char *names[] = {"Status", "About", "Notes", "Settings", "Timer"};
    static const char *positions[] = {"1 / 5", "2 / 5", "3 / 5", "4 / 5", "5 / 5"};
    if (selection >= 5) selection = 0;
    int height = (HEIGHT - 2 * layout->header) / 5;
    if (height > layout->menu_height) height = layout->menu_height;
    toolbar(layout, "Home", false);
    for (unsigned i = 0; i < 5; i++) {
        int y = (HEIGHT - 5 * height) / 2 + i * height;
        int center = y + height / 2;
        bool ink = i != selection;
        if (!ink) rectangle(12, y, TEXT_WIDTH, height, true);
        label(24, y + (height - cap_height(layout->body)) / 2, names[i], layout->body, ink);
        for (int j = 0; j < layout->radius - 1; j++) {
            rectangle(214 - j, center - 1 - j, 2, 2, ink);
            rectangle(214 - j, center - 1 + j, 2, 2, ink);
        }
    }
    system_footer(layout, "System", positions[selection]);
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
    const Layout *layout = begin_frame(size);
    const char *names[] = {"Text size", "Theme"};
    const char *values[] = {layout->size == 12 ? "12 px" : layout->size == 14 ? "14 px" :
                            layout->size == 17 ? "17 px" : "15 px",
                            theme == UI_DARK ? "Dark" : theme == UI_LIGHT ? "Light" : "System"};
    toolbar(layout, "Settings", true);
    for (unsigned i = 0; i < 2; i++) {
        int y = layout->settings_top + i * layout->settings_step;
        int center = y + layout->menu_height / 2;
        bool ink = i != selection;
        label(12, y - cap_height(layout->caption) - 8, names[i], layout->caption, true);
        rectangle(12, y, TEXT_WIDTH, layout->menu_height, true);
        if (ink) rectangle(13, y + 1, TEXT_WIDTH - 2, layout->menu_height - 2, false);
        label((WIDTH - measure(values[i], layout->body)) / 2, center - cap_height(layout->body) / 2,
              values[i], layout->body, ink);
        for (int j = 0; j < layout->radius - 1; j++) {
            rectangle(32 + j, center - 1 - j, 2, 2, ink);
            rectangle(32 + j, center - 1 + j, 2, 2, ink);
            rectangle(206 - j, center - 1 - j, 2, 2, ink);
            rectangle(206 - j, center - 1 + j, 2, 2, ink);
        }
    }
    system_footer(layout, "Display", error ? "Not saved" : "Auto-save");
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
    const Layout *layout = begin_frame(size);
    switch (page) {
    case SPLASH:
        for (int y = 0; y < 41; ++y)
            for (int i = 0; i < 14; ++i) pixels[139 + y][8 + i] = wordmark[y][i];
        return;
    case HOME:
        launcher(layout, selection);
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
    const Layout *layout = begin_frame(size);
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
    rectangle(12, 150, TEXT_WIDTH, 1, true);
    rectangle(12, 148, TEXT_WIDTH * (duration - remaining) / duration, 5, true);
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
    button(layout, 12, 130, running ? "Pause" : !remaining ? "Again" : "Start", true, true);
    button(layout, 150, 78, "Reset", false, true);
}

void ui_notes(const char *text, unsigned start, unsigned end, unsigned flags, unsigned size)
{
    const Layout *layout = begin_frame(size);
    Face face = layout->body;
    int pitch = layout->pitch, rows = layout->rows, baseline = layout->size;
    toolbar(layout, "Notes", true);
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
            if (c == UINT32_MAX) return;
            const Glyph *g = font_glyph(c == '\n' ? ' ' : c, face);
            if (selected) rectangle(x, y, g->advance, pitch, true);
            if (c != '\n') draw_glyph(x, y + baseline, g, !selected);
            x += g->advance;
        }
        if (!next) break;
    }
    if (next) rectangle(234, layout->footer - 14, 2, 10, true);
    while (*p) p++;
    status((unsigned)(p - text), flags, layout);
}

#ifdef __wasm__
static char input[513];
char *ui_input(void) { return input; }
uint8_t *ui_frame(void) { return pixels[0]; }
#endif
