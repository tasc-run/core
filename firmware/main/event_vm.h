// SPDX-License-Identifier: MPL-2.0
#pragma once
#include "notes_vm.h"

enum { EVENT_RESTORE, EVENT_TOGGLE, EVENT_RESET, EVENT_PREV, EVENT_NEXT, EVENT_TICK, EVENT_SUSPEND };

// State is private to the guest. The current native component is a countdown.
typedef struct {
    uint32_t state, remaining, duration;
    bool running;
} EventFrame;

Vm *event_vm_new(const Package *package, uint32_t saved, EventFrame *out);
bool event_vm_step(Vm *vm, uint32_t event, uint32_t value, uint32_t state, EventFrame *out);
