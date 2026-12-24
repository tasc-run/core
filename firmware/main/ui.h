// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdint.h>
#include <stdbool.h>

// One bit per pixel, most significant bit first. The driver supplies the palette.
enum { WIDTH = 240, HEIGHT = 320, STRIDE = WIDTH / 8 };
extern uint8_t pixels[HEIGHT][STRIDE];

void rectangle(int x, int y, int width, int height, bool ink);
typedef enum { BODY, COMPACT, SMALL, MINI, TITLE } Face;
void label(int x, int y, const char *text, Face face, bool ink);

// Input is valid, NUL-terminated UTF-8. Selection offsets are byte boundaries.
enum { UI_WRITABLE = 1, UI_DIRTY = 2, UI_UNAVAILABLE = 4 };
void ui_notes(const char *text, unsigned start, unsigned end, unsigned flags, unsigned size);
