// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdbool.h>
#include <stdint.h>

// Validate the same UTC wire record at the service and SQLite boundaries.
enum { FIRST = 15778080, LIMIT = 68374080 };
static inline unsigned read32(const uint8_t *p)
{
    return p[0] | p[1] << 8 | p[2] << 16 | (unsigned)p[3] << 24;
}
static inline bool valid_text(const uint8_t *s, unsigned n)
{
    bool content = false;
    for (unsigned i = 0; i < n;) {
        unsigned c = s[i++];
        if (!c) {
            while (i < n) if (s[i++]) return false;
            return content;
        }
        if (c < 32 || c == 127) return false;
        if (c != 32) content = true;
        if (c < 128) continue;
        if (c < 194 || c > 244) return false;
        unsigned rest = c < 224 ? 1 : c < 240 ? 2 : 3;
        c &= 63u >> rest;
        if (i + rest >= n) return false;
        for (unsigned j = 0; j < rest; ++j) {
            unsigned next = s[i++];
            if ((next & 192) != 128) return false;
            c = (c << 6) | (next & 63);
        }
        if (c < 160 || (rest == 2 && c < 2048) || (rest == 3 && c < 65536) ||
            (c >= 0xd800 && c <= 0xdfff) || c > 0x10ffff) return false;
    }
    return false;
}
static inline bool org_valid_record(const uint8_t *r)
{
    unsigned t = read32(r);
    return r[4] >= 1 && r[4] <= 4 && (r[5] == 0 || r[5] == 10 || r[5] == 60 || r[5] == 255)
        && r[6] < 4 && r[7] < 4 && valid_text(r + 8, 80)
        && ((!t && r[4] == 3 && r[5] == 255 && !r[7]) || (t >= FIRST && t < LIMIT));
}
