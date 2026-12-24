// SPDX-License-Identifier: MPL-2.0
#pragma once
#include "notes_vm.h"
#include "app_db.h"
#include "widget_page.h"

enum {
    EVENT_RESTORE, EVENT_TOGGLE, EVENT_RESET, EVENT_PREV, EVENT_NEXT, EVENT_TICK, EVENT_SUSPEND, EVENT_KEY,
    EVENT_OLDER, EVENT_NEWER, EVENT_RECALL, EVENT_ERASE_HISTORY, EVENT_COPY, EVENT_PASTE
};
enum { EVENT_DATA_BYTES = 512, EVENT_CLIP_BYTES = 32 };

// A guest selects a countdown or the optional TUI1 component layout.
typedef struct {
    uint32_t state, remaining, duration;
    bool running;
    WidgetPage page;
} EventFrame;

Vm *event_vm_new(const Package *package, uint32_t saved, const uint8_t *data, EventFrame *out);
const uint8_t *event_vm_data(const Vm *vm);
uint8_t *event_vm_clipboard(Vm *vm);
const DbSchema *event_vm_schema(const Vm *vm);
bool event_vm_step(Vm *vm, uint32_t event, uint32_t value, uint32_t state, EventFrame *out);
