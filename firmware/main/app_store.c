// SPDX-License-Identifier: MPL-2.0
#include "app_manager.h"
#include "esp_partition.h"
#include "nvs.h"
#include "psa/crypto.h"
#include <stdlib.h>
#include <string.h>

static const esp_partition_t *partition, *databases;

// Preserve the 72, 76 and 588 byte layouts. Format 4 stores just the common
// header and DbRef in NVS. SQLite alone supplies its row data after reboot.
static size_t record_size(const AppRecord *record)
{
    if (record->format == RECORD_SQLITE) return offsetof(AppRecord, data) + sizeof(DbRef);
    if (record->format == RECORD_PRIVATE) return offsetof(AppRecord, database);
    return record->format == ABI_EVENTS ? offsetof(AppRecord, data) : offsetof(AppRecord, state);
}

static size_t address(unsigned slot, unsigned bank)
{
    return (2 * slot + bank - 1) * DB_BANK_BYTES;
}

static bool load_database(unsigned slot, AppRecord *record)
{
    DbRef *ref = &record->database;
    memcpy(ref, record->data, sizeof *ref);
    if (slot >= APP_COUNT || !ref->bank || ref->bank > 2 || !ref->length ||
        ref->length > DB_LIMIT || ref->reserved || !db_valid(&ref->schema)) return false;
    uint8_t *image = calloc(1, ref->length + DB_PADDING);
    if (!image) return false;
    bool ok = esp_partition_read(databases, address(slot, ref->bank), image, ref->length) == ESP_OK &&
              package_matches(image, ref->length, ref->digest) &&
              db_decode(&ref->schema, record->data, image, ref->length);
    free(image);
    return ok;
}

// Skip blank flash and only erase occupied sectors. In the normal rotation
// Calculator writes 2 KiB and retires a single 4 KiB sector per changed table.
static bool erase_used(size_t start, size_t length)
{
    enum { SECTOR = 4096 };
    uint32_t chunk[64];
    for (size_t at = start; at < start + length; at += SECTOR) {
        bool blank = true;
        for (size_t i = 0; blank && i < SECTOR; i += sizeof chunk) {
            if (esp_partition_read(databases, at + i, chunk, sizeof chunk) != ESP_OK) return false;
            for (unsigned j = 0; j < sizeof chunk / sizeof *chunk; j++)
                if (chunk[j] != UINT32_MAX) { blank = false; break; }
        }
        if (!blank && esp_partition_erase_range(databases, at, SECTOR) != ESP_OK) return false;
    }
    return true;
}

// Never overwrite the bank named by the committed NVS record. A failed
// write, readback or interrupted update leaves that bank authoritative.
static bool stage(unsigned slot, DbRef *ref, const uint8_t *rows)
{
    if (slot >= APP_COUNT || ref->bank > 2) return false;
    const unsigned bank = ref->bank == 1 ? 2 : 1;
    const size_t start = address(slot, bank);
    uint8_t *image = calloc(1, DB_LIMIT + DB_PADDING);
    if (!image) return false;
    size_t length = db_encode(&ref->schema, rows, image);
    size_t hashed = 0;
    bool ok = length && psa_hash_compute(PSA_ALG_SHA_256, image, length, ref->digest,
                                          sizeof ref->digest, &hashed) == PSA_SUCCESS &&
              hashed == sizeof ref->digest &&
              erase_used(start, DB_LIMIT) &&
              esp_partition_write(databases, start, image, length) == ESP_OK;
    if (ok) {
        memset(image, 0, length);
        ok = esp_partition_read(databases, start, image, length) == ESP_OK &&
             package_matches(image, length, ref->digest);
    }
    free(image);
    if (ok) { ref->bank = bank; ref->length = length; }
    return ok;
}

static bool read_bytes(size_t offset, uint8_t *bytes, size_t size)
{
    return esp_partition_read(partition, offset, bytes, size) == ESP_OK;
}

static bool raw_get(unsigned slot, AppRecord *record, bool *found)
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

static bool get(unsigned slot, AppRecord *record, bool *found)
{
    if (!raw_get(slot, record, found)) return false;
    if (*found && record->format == RECORD_SQLITE && !load_database(slot, record)) {
        // Keep a damaged slot occupied for explicit removal. Other apps can boot.
        record->database.bank = 0;
        memset(record->data, 0, sizeof record->data);
    }
    return true;
}

static bool put(unsigned slot, const AppRecord *record)
{
    if (slot >= APP_COUNT) return false;
    char key[] = {'s', (char)('0' + slot), 0};
    nvs_handle_t handle;
    AppRecord wire = *record, saved;
    if (record->format == RECORD_SQLITE)
        memcpy(wire.data, &record->database, sizeof record->database);
    if (nvs_open("app_store", NVS_READWRITE, &handle) != ESP_OK) return false;
    size_t size = record_size(record);
    bool ok = nvs_set_blob(handle, key, &wire, size) == ESP_OK && nvs_commit(handle) == ESP_OK;
    nvs_close(handle);
    bool found;
    if (!ok || !raw_get(slot, &saved, &found) || !found || memcmp(&saved, &wire, size)) return false;
    // The new reference or removal marker is durable. Retire old contents.
    if (!record->bank) return erase_used(address(slot, 1), 2 * DB_BANK_BYTES);
    if (record->format == RECORD_SQLITE)
        return erase_used(address(slot, 3 - record->database.bank), DB_LIMIT);
    return true;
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
    static const AppStore store = {read_bytes, get, put, erase, write_bytes, stage};
    partition = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, 0x40, "apps");
    databases = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, 0x41, "appdb");
    return partition && partition->size == 2 * APP_COUNT * BANK_SIZE && databases &&
           databases->size == 2 * APP_COUNT * DB_BANK_BYTES ? &store : NULL;
}
