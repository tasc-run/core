// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

enum {
    ABI_NOTES = 1, ABI_EVENTS = 2,
    NOTES_READ = 1, NOTES_WRITE = 2, NOTES_ALL = NOTES_READ | NOTES_WRITE,
    DATA_READ = 1, DATA_WRITE = 2, DATA_ALL = DATA_READ | DATA_WRITE,
    PACKAGE_HEADER = 48, PACKAGE_V1_HEADER = 56, PACKAGE_DIGEST = 32
};

typedef struct {
    const uint8_t *module;
    uint32_t size, revision;
    uint32_t required, optional;
    uint8_t requested, format, abi;
} Package;

bool package_hex(const char *input, uint8_t *out, size_t count);

// Supplied by the platform. Verify the header and payload against the reviewed pin.
bool package_matches(const uint8_t *data, size_t size, const uint8_t *pin);
bool package_open(Package *out, const uint8_t *data, size_t size,
                  const char *trusted_id, const uint8_t *pin);
uint8_t package_grants(const Package *package, uint8_t policy);
