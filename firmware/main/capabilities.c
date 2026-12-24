// SPDX-License-Identifier: MPL-2.0
#include "capabilities.h"
#include <stdio.h>
#include <string.h>

static const char *const names[] = FEATURE_NAMES;
static uint32_t enabled;

void device_configure(uint32_t ready, uint32_t allowed)
{
    enabled = tasc_enabled(BOARD_SUPPORTED, ready, allowed);
}

void device_disable(uint32_t mask)
{
    enabled &= ~mask;
}

uint32_t device_enabled(void)
{
    return enabled;
}

uint32_t device_missing(uint32_t required)
{
    return tasc_missing(enabled, required);
}

const char *device_first_feature(uint32_t mask)
{
    for (unsigned i = 0; i < sizeof names / sizeof names[0]; i++)
        if (mask & (UINT32_C(1) << i)) return names[i];
    return "unknown";
}

void device_report(void (*line)(const char *), const char *feature)
{
    char text[112];
    if (!feature) {
        snprintf(text, sizeof text, "DEVICE %u %s %08lx %08lx %s", (unsigned)BOARD_VERSION,
                 BOARD_ID, (unsigned long)BOARD_SUPPORTED, (unsigned long)enabled, BOARD_MODEL);
        line(text);
        return;
    }
    for (unsigned i = 0; i < sizeof names / sizeof names[0]; i++) {
        if (strcmp(feature, names[i])) continue;
        const uint32_t bit = UINT32_C(1) << i;
        snprintf(text, sizeof text, "FEATURE %s %s", names[i], (enabled & bit) ? "enabled" :
                 (BOARD_SUPPORTED & bit) ? "unavailable" : "unsupported");
        line(text);
        return;
    }
    line("FEATURE unknown unsupported");
}
