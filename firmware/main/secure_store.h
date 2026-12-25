// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "esp_partition.h"
#include "nvs.h"

enum { SECURE_IV = 12, SECURE_TAG = 16, SECURE_OVERHEAD = SECURE_IV + SECURE_TAG };

#ifdef ESP_PLATFORM
// Before shell_boot: mandatory on boards, opt-in on fresh QEMU profiles.
// The key lives in an opaque volatile PSA slot until power-off.
bool secure_store_boot(void);
bool secure_store_enabled(void);
bool secure_store_nonce(uint8_t wire[SECURE_IV]);
esp_err_t secure_get_blob(nvs_handle_t handle, const char *space, const char *key,
                          void *out, size_t *size);
esp_err_t secure_set_blob(nvs_handle_t handle, const char *space, const char *key,
                          const void *in, size_t size);
bool secure_read(const esp_partition_t *part, size_t at, unsigned index, void *out, size_t size);
bool secure_write(const esp_partition_t *part, size_t at, unsigned index, const void *in, size_t size);
#else
// The existing Linux flash fault-injection suites use the legacy wire format.
// The protected backend requires the IDF PSA key store and runs under QEMU.
static inline bool secure_store_enabled(void) { return false; }
#define secure_get_blob(h, ns, k, b, n) nvs_get_blob(h, k, b, n)
#define secure_set_blob(h, ns, k, b, n) nvs_set_blob(h, k, b, n)
#define secure_read(p, a, i, b, n) (esp_partition_read(p, a, b, n) == ESP_OK)
#define secure_write(p, a, i, b, n) (esp_partition_write(p, a, b, n) == ESP_OK)
#endif

static inline size_t stored_size(size_t size)
{
    return size + (secure_store_enabled() ? SECURE_OVERHEAD : 0);
}
