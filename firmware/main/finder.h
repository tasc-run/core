// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdbool.h>
#include <stdint.h>

// Disposable virtual phone slots. Never persist these as credentials.
typedef struct {
    uint32_t state, opened, left, found, rang;
    bool guest, blocked, mesh;
} Finder;

bool finder_tick(Finder *f, uint32_t now, bool blocked);
// True means return to Settings.
bool finder_action(Finder *f, uint32_t now, unsigned selection);
void finder_leave(Finder *f);
const char *finder_peer(Finder *f, uint32_t now, const char *request);
bool finder_mesh(Finder *f);
unsigned finder_route(const Finder *f, const char *input);
bool finder_timed(const Finder *f);
