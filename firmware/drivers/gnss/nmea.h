// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdbool.h>
#include <stdint.h>

enum { NMEA_MAX = 82, GNSS_TTL = 30000 };
typedef struct {
    char frame[NMEA_MAX + 1], gga[NMEA_MAX + 1];
    unsigned used, status, seconds, rmc_seconds;
    uint32_t stamp, rmc_stamp, minute;
    int32_t lat, lon, rmc_lat, rmc_lon;
} Receiver;

void receiver_lost(Receiver *r);
void receiver_expire(Receiver *r, uint32_t tick);
// Feed one byte at a time. True only on a complete, accepted GGA or RMC.
bool receiver_byte(Receiver *r, uint8_t byte, uint32_t tick);
bool receiver_sentence(Receiver *r, const char *line, uint32_t tick);
uint32_t receiver_utc(const Receiver *r);
