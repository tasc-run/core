// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdint.h>

// TUI1 is an array of bytes. No guest pointers survive an event.
typedef struct {
    uint8_t action, primary;
    char label[4];
} WidgetKey;
typedef struct {
    char magic[4];
    uint8_t columns, count, reserved[2];
    char title[16];
    WidgetKey keys[20];
} WidgetLayout;
_Static_assert(sizeof(WidgetLayout) == 144, "TUI1 layout");

typedef struct {
    WidgetLayout layout;
    char value[17], caption[21];
    uint8_t focus;
} WidgetPage;
