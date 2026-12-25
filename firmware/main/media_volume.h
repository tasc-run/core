// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// The emulated driver accepts encrypted files. Hardware reads the SD slot.
const char *volume_command(char *command, unsigned flags);
bool volume_save(const char *id, const uint8_t *bytes, size_t size);
bool volume_close(void);
bool volume_active(void);

// Only the authenticated image decoder can bind a native source.
bool cart_load(unsigned index, const uint8_t *data, size_t size);
