// SPDX-License-Identifier: MPL-2.0
#include "capabilities.h"
#include <stdio.h>
#include <string.h>

static const char *const names[] = FEATURE_NAMES;
static uint32_t enabled, initialized, policy, power_policy;

static void resolve(void)
{
    enabled = tasc_enabled(BOARD_SUPPORTED, initialized, policy & power_policy);
    // Loss of the backing store must also withdraw its protection guarantee.
    if (!(enabled & FEATURE_STORAGE)) enabled &= ~FEATURE_STORAGE_PROTECTED;
}

void device_configure(uint32_t ready, uint32_t allowed)
{
    initialized = ready;
    policy = allowed;
    power_policy = FEATURE_ALL;
    resolve();
}

void device_gnss(bool active)
{
    if (active) initialized |= FEATURE_GNSS;
    else initialized &= ~FEATURE_GNSS;
    resolve();
}

void device_radio(bool active)
{
    if (active) initialized |= FEATURE_LORA;
    else initialized &= ~FEATURE_LORA;
    resolve();
}

void device_clock_synced(void)
{
    initialized |= FEATURE_CLOCK;
    resolve();
}

void device_disable(uint32_t mask)
{
    initialized &= ~mask;
    resolve();
}

uint32_t device_ready(void)
{
    return initialized;
}

void device_power(uint32_t power)
{
    power_policy = FEATURE_ALL;
    if (power & POWER_SENSORS_BLOCKED) power_policy &= ~(FEATURE_GNSS | FEATURE_IMU);
    if (power & POWER_SLEEPING)
        power_policy &= ~(FEATURE_TIMER | FEATURE_CLOCK | FEATURE_WIFI | FEATURE_BLUETOOTH | FEATURE_LORA);
    resolve();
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
