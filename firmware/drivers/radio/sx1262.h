// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdbool.h>
#include <stdint.h>

typedef enum {
    RADIO_READY, RADIO_UNMOUNTED, RADIO_BUSY, RADIO_IO, RADIO_INVALID, RADIO_CLEANUP
} RadioStatus;

// A plausible GetStatus reply only. No identification, mesh or RF coverage test.
RadioStatus tdeck_radio_probe(void);
const char *radio_status_name(RadioStatus status);

typedef struct {
    bool (*attach)(void);
    bool (*busy)(void);
    bool (*exchange)(const uint8_t tx[2], uint8_t rx[2]);
    // Must also handle a partially completed attach.
    bool (*release)(void);
} RadioBus;

RadioStatus sx1262_probe(const RadioBus *bus, bool mounted);
