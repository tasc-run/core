// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdbool.h>
#include <stdint.h>

// 32 slots of 96 bytes. The single shell task loads before saving. A failed
// load or ambiguous reference write locks the store until the next load.
bool organizer_load(uint8_t *records);
bool organizer_save(const uint8_t *records);
