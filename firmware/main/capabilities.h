// SPDX-License-Identifier: MPL-2.0
#pragma once
#include "core.h"
#include "../drivers/device.h"

// Configure once per boot, before opening any apps.
void device_configure(uint32_t ready, uint32_t allowed);
// A failed driver stays unavailable until the next boot.
void device_disable(uint32_t mask);
uint32_t device_ready(void);
// Policy may temporarily suppress services. Never resurrect a failed driver.
void device_power(uint32_t power);
uint32_t device_enabled(void);
uint32_t device_missing(uint32_t required);
void device_report(void (*line)(const char *), const char *feature);
const char *device_first_feature(uint32_t mask);
