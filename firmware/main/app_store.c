// SPDX-License-Identifier: MPL-2.0
#include "app_manager.h"
#include "esp_partition.h"
#include "nvs.h"
#include <string.h>

static const esp_partition_t *partition;

// One blob commits the grant, selected bank and private checkpoint together.
// Preserve existing 72-byte Notes and 76-byte event records on writes.
static size_t record_size(const AppRecord *record)
{
    if (record->format == RECORD_PRIVATE) return sizeof *record;
    return record->format == ABI_EVENTS ? offsetof(AppRecord, data) : offsetof(AppRecord, state);
}

static bool read_bytes(size_t offset, uint8_t *bytes, size_t size)
{
    return esp_partition_read(partition, offset, bytes, size) == ESP_OK;
}

static bool get(unsigned slot, AppRecord *record, bool *found)
{
    char key[] = {'s', (char)('0' + slot), 0};
    nvs_handle_t handle;
    *record = (AppRecord){0};
    size_t size = sizeof *record;
    esp_err_t err = nvs_open("app_store", NVS_READONLY, &handle);
    if (err == ESP_OK) {
        err = nvs_get_blob(handle, key, record, &size);
        nvs_close(handle);
    }
    *found = err == ESP_OK && size == record_size(record);
    return *found || err == ESP_ERR_NVS_NOT_FOUND;
}

static bool put(unsigned slot, const AppRecord *record)
{
    char key[] = {'s', (char)('0' + slot), 0};
    nvs_handle_t handle;
    if (nvs_open("app_store", NVS_READWRITE, &handle) != ESP_OK) return false;
    bool ok = nvs_set_blob(handle, key, record, record_size(record)) == ESP_OK &&
              nvs_commit(handle) == ESP_OK;
    nvs_close(handle);
    AppRecord saved;
    bool found;
    return ok && get(slot, &saved, &found) && found && !memcmp(&saved, record, sizeof saved);
}

static bool erase(size_t offset, size_t size)
{
    return esp_partition_erase_range(partition, offset, size) == ESP_OK;
}

static bool write_bytes(size_t offset, const uint8_t *bytes, size_t size)
{
    return esp_partition_write(partition, offset, bytes, size) == ESP_OK;
}

const AppStore *app_store_init(void)
{
    static const AppStore store = {read_bytes, get, put, erase, write_bytes};
    partition = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, 0x40, "apps");
    return partition && partition->size == 2 * APP_COUNT * BANK_SIZE ? &store : NULL;
}
