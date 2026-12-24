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
        if (c > 'Z') continue;
        for (int row = 0; row < 7; ++row) {
            for (int col = 0; col < 5; ++col) {
                if (font[c][row] & (16 >> col)) {
                    rectangle(x + col * scale, y + row * scale, scale, scale, ink);
                }
            }
        }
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
    if (shell->page == SPLASH) {
        logo(8, 139);
        return;
    }
    logo(2, 14);
    rectangle(16, 70, 208, 2, true);
    rectangle(16, 268, 208, 2, true);
    if (shell->page == HOME) {
        label(178, 34, "Home", 2, true);
        for (unsigned i = 0; i < 2; ++i) {
            int y = 96 + 74 * i;
            bool selected = i == shell->selection;
            if (selected) rectangle(16, y, 208, 64, true);
            label(30, y + 22, i == 0 ? "Status" : "About", 3, !selected);
            label(195, y + 22, ">", 3, !selected);
        }
        label(16, 287, "Up Down     Open", 2, true);
    } else {
        label(16, 287, "< Back", 2, true);
        if (shell->page == STATUS) {
            char heap[24];
            snprintf(heap, sizeof heap, "%lu B", (unsigned long)shell->platform->free_heap());
            label(154, 34, "Status", 2, true);
            label(16, 100, "Heap free", 2, true);
            label(16, 127, heap, 3, true);
            label(16, 183, "Storage", 2, true);
            label(16, 210, shell->storage ? "Ready" : "Unavailable", 3, true);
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
