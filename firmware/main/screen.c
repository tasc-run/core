// SPDX-License-Identifier: MPL-2.0
#include "screen.h"
#include "wordmark.h"

#include <stdio.h>
#include <string.h>

enum { WIDTH = 240, HEIGHT = 320, STRIDE = WIDTH / 8 };
static uint8_t pixels[HEIGHT][STRIDE];

// An original 5 x 7 uppercase pixel alphabet for the emulator console.
static const uint8_t font[][7] = {
    ['A'] = {14,17,17,31,17,17,17}, ['B'] = {30,17,17,30,17,17,30},
    ['C'] = {14,17,16,16,16,17,14}, ['D'] = {30,17,17,17,17,17,30},
    ['E'] = {31,16,16,30,16,16,31}, ['F'] = {31,16,16,30,16,16,16},
    ['G'] = {14,17,16,23,17,17,14}, ['H'] = {17,17,17,31,17,17,17},
    ['I'] = {31,4,4,4,4,4,31},       ['J'] = {7,2,2,2,2,18,12},
    ['K'] = {17,18,20,24,20,18,17}, ['L'] = {16,16,16,16,16,16,31},
    ['M'] = {17,27,21,21,17,17,17}, ['N'] = {17,25,25,21,19,19,17},
    ['O'] = {14,17,17,17,17,17,14}, ['P'] = {30,17,17,30,16,16,16},
    ['Q'] = {14,17,17,17,21,18,13}, ['R'] = {30,17,17,30,20,18,17},
    ['S'] = {15,16,16,14,1,1,30},   ['T'] = {31,4,4,4,4,4,4},
    ['U'] = {17,17,17,17,17,17,14}, ['V'] = {17,17,17,17,17,10,4},
    ['W'] = {17,17,17,21,21,21,10}, ['X'] = {17,17,10,4,10,17,17},
    ['Y'] = {17,17,10,4,4,4,4},     ['Z'] = {31,1,2,4,8,16,31},
    ['0'] = {14,17,19,21,25,17,14}, ['1'] = {4,12,4,4,4,4,14},
    ['2'] = {14,17,1,2,4,8,31},     ['3'] = {30,1,1,14,1,1,30},
    ['4'] = {2,6,10,18,31,2,2},     ['5'] = {31,16,16,30,1,1,30},
    ['6'] = {14,16,16,30,17,17,14}, ['7'] = {31,1,2,4,8,8,8},
    ['8'] = {14,17,17,14,17,17,14}, ['9'] = {14,17,17,15,1,1,14},
    ['.'] = {0,0,0,0,0,6,6},        ['-'] = {0,0,0,31,0,0,0},
    ['>'] = {16,8,4,2,4,8,16},      ['<'] = {1,2,4,8,4,2,1},
    ['!'] = {4,4,4,4,4,0,4},        ['?'] = {14,17,1,2,4,0,4},
    [','] = {0,0,0,0,0,4,8},        [':'] = {0,6,6,0,6,6,0},
    [';'] = {0,6,6,0,6,4,8},        ['\''] = {4,4,8,0,0,0,0},
    ['"'] = {10,10,10,0,0,0,0},     ['('] = {2,4,8,8,8,4,2},
    [')'] = {8,4,2,2,2,4,8},        ['/'] = {1,1,2,4,8,16,16},
    ['+'] = {0,4,4,31,4,4,0},       ['='] = {0,0,31,0,31,0,0},
    ['#'] = {10,10,31,10,31,10,10}, ['*'] = {0,21,14,31,14,21,0},
    ['@'] = {14,17,23,21,23,16,14}, ['&'] = {12,18,20,8,21,18,13},
    ['%'] = {24,25,2,4,8,19,3},     ['_'] = {0,0,0,0,0,0,31},
};

static void rectangle(int x, int y, int width, int height, bool ink)
{
    for (int j = y; j < y + height && j < HEIGHT; ++j) {
        for (int i = x; i < x + width && i < WIDTH; ++i) {
            uint8_t mask = 0x80u >> (i % 8);
            if (ink) pixels[j][i / 8] |= mask;
            else pixels[j][i / 8] &= (uint8_t)~mask;
        }
    }
}

static void label(int x, int y, const char *text, int scale, bool ink)
{
    for (; *text && x + 5 * scale <= WIDTH; ++text, x += 6 * scale) {
        unsigned char c = (unsigned char)*text;
        if (c >= 'a' && c <= 'z') c -= 'a' - 'A';
        if (c >= sizeof font / sizeof font[0]) continue;
        for (int row = 0; row < 7; ++row) {
            for (int col = 0; col < 5; ++col) {
                if (font[c][row] & (16 >> col)) {
                    rectangle(x + col * scale, y + row * scale, scale, scale, ink);
                }
            }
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

static void preview(const Shell *shell)
{
    label(166, 34, "Notes", 2, true);
    if (!shell->core.storage || !*shell->core.note) {
        label(16, 100, shell->core.storage ? "Empty note" : "Unavailable", 2, true);
        return;
    }
    const char *text = shell->core.note;
    int row = 0, col = 0;
    while (*text) {
        uint32_t c = note_next(&text);
        if (c == '\n' || col == 17) {
            col = 0;
            ++row;
        }
        if (row >= 8) {
            label(190, 287, "...", 2, true);
            break;
        }
        if (c == '\n') continue;
        int x = 16 + 12 * col++, y = 90 + 22 * row;
        if (c >= 'a' && c <= 'z') c -= 'a' - 'A';
        if (c >= 0xe0 && c <= 0xff) c -= 32;
        if (c == 0x2019) c = '\'';
        // Draw Italian accents in the gap above the 5 x 7 glyphs.
        if (c == 0xc0 || c == 0xc8 || c == 0xc9 || c == 0xcc || c == 0xd2 || c == 0xd9) {
            rectangle(x + (c == 0xc9 ? 6 : 2), y - 6, 2, 2, true);
            rectangle(x + 4, y - 4, 2, 2, true);
            c = c == 0xc0 ? 'A' : c <= 0xc9 ? 'E' : c == 0xcc ? 'I' : c == 0xd2 ? 'O' : 'U';
        }
        if (c != ' ' && (c >= sizeof font / sizeof font[0] ||
                         !memcmp(font[c], (uint8_t[7]){0}, 7))) c = '?';
        char glyph[] = {(char)c, '\0'};
        label(x, y, glyph, 2, true);
    }
}

static void logo(int byte_x, int y)
{
    for (int i = 0; i < 41; ++i) {
        memcpy(&pixels[y + i][byte_x], wordmark[i], sizeof wordmark[i]);
    }
}

void screen_draw(const Shell *shell)
{
    memset(pixels, 0, sizeof pixels);
    if (shell->core.page == SPLASH) {
        logo(8, 139);
        return;
    }
    logo(2, 14);
    rectangle(16, 70, 208, 2, true);
    rectangle(16, 268, 208, 2, true);
    if (shell->core.page == HOME) {
        label(178, 34, "Home", 2, true);
        static const char *names[] = {"Status", "About", "Notes"};
        for (unsigned i = 0; i < 3; ++i) {
            int y = 84 + 60 * i;
            bool selected = i == shell->core.selection;
            if (selected) rectangle(16, y, 208, 52, true);
            label(30, y + 16, names[i], 3, !selected);
            label(195, y + 16, ">", 3, !selected);
        }
        label(16, 287, "Up Down     Open", 2, true);
    } else {
        label(16, 287, "< Back", 2, true);
        if (shell->core.page == STATUS) {
            char heap[24];
            snprintf(heap, sizeof heap, "%lu B", (unsigned long)shell->platform->free_heap());
            label(154, 34, "Status", 2, true);
            label(16, 100, "Heap free", 2, true);
            label(16, 127, heap, 3, true);
            label(16, 183, "Storage", 2, true);
            label(16, 210, shell->core.storage ? "Ready" : "Unavailable", 3, true);
        } else if (shell->core.page == NOTES) {
            preview(shell);
        } else {
            label(166, 34, "About", 2, true);
            label(16, 100, "Firmware", 2, true);
            label(16, 127, shell->platform->version, 3, true);
            label(16, 183, "Target", 2, true);
            label(16, 210, shell->platform->target, 3, true);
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
