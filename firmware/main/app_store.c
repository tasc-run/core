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

enum { BLOCK = 1024 };
typedef struct {
    unsigned source, destination, length, written;
} Banks;

// Read the immutable source until SQLite has supplied a replacement block.
// The flash driver never holds a full file or a second app's data in memory.
static bool bank_read(void *context, unsigned offset, void *bytes, unsigned size)
{
    Banks *b = context;
    while (size) {
        unsigned n = BLOCK - offset % BLOCK;
        if (n > size) n = size;
        bool staged = (b->written >> (offset / BLOCK)) & 1u;
        if (!staged && offset+n > b->length) return false;
        unsigned start = staged ? b->destination : b->source;
        if (esp_partition_read(databases, start + offset, bytes, n) != ESP_OK) return false;
        bytes = (uint8_t *)bytes + n;
        offset += n;
        size -= n;
    }
    return true;
}

static bool bank_write(void *context, unsigned offset, const void *bytes, unsigned size)
{
    Banks *b = context;
    if (offset % BLOCK || offset >= DB_LIMIT || size != BLOCK) return false;
    unsigned bit = 1u << (offset / BLOCK);
    if ((b->written & bit) || esp_partition_write(databases, b->destination + offset, bytes, size) != ESP_OK)
        return false;
    uint8_t check[128];
    for (unsigned i = 0; i < size; i += sizeof check)
        if (esp_partition_read(databases, b->destination + offset + i, check, sizeof check) != ESP_OK ||
            memcmp(check, (const uint8_t *)bytes + i, sizeof check)) return false;
    b->written |= bit;
    return true;
}

// Hash in bounded chunks, both for cold verification and before publishing
// the staged bank. Only changed blocks come from the SQLite pager.
static bool digest_bank(unsigned start, unsigned length, uint8_t *digest)
{
    psa_hash_operation_t op = PSA_HASH_OPERATION_INIT;
    if (psa_hash_setup(&op, PSA_ALG_SHA_256) != PSA_SUCCESS) return false;
    uint8_t chunk[256];
    bool ok = length && !(length % BLOCK) && length <= DB_LIMIT;
    for (unsigned at = 0; ok && at < length; at += sizeof chunk)
        ok = esp_partition_read(databases, start+at, chunk, sizeof chunk) == ESP_OK &&
             psa_hash_update(&op, chunk, sizeof chunk) == PSA_SUCCESS;
    size_t n;
    ok = ok && psa_hash_finish(&op, digest, PACKAGE_DIGEST, &n) == PSA_SUCCESS && n == PACKAGE_DIGEST;
    if (!ok) psa_hash_abort(&op);
    return ok;
}

static bool load_page(unsigned slot, const DbRef *ref, unsigned page, uint8_t *rows)
{
    if (slot >= APP_COUNT || !ref->bank || ref->bank > 2 || !ref->length ||
        ref->length > DB_LIMIT || ref->length % BLOCK) return false;
    Banks b = {.source = address(slot, ref->bank), .length = ref->length};
    DbFile file = {&b, b.length, bank_read, NULL};
    return db_read_page(&file, &ref->schema, page, rows);
}

static bool load_database(unsigned slot, AppRecord *record)
{
    DbRef *ref = &record->database;
    memcpy(ref, record->data, sizeof *ref);
    if (slot >= APP_COUNT || !ref->bank || ref->bank > 2 || !ref->length ||
        ref->length > DB_LIMIT || ref->reserved || !db_valid(&ref->schema)) return false;
    if (db_pages(&ref->schema) > 1) {
        uint8_t digest[PACKAGE_DIGEST];
        return digest_bank(address(slot, ref->bank), ref->length, digest) &&
               !memcmp(digest, ref->digest, sizeof digest) && load_page(slot, ref, 0, record->data);
    }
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

static bool stage_page(unsigned slot, const AppRecord *prior, DbRef *ref, unsigned page, const uint8_t *rows)
{
    const DbRef *old = prior->format == RECORD_SQLITE ? &prior->database : NULL;
    if (slot >= APP_COUNT || (old && (!old->bank || old->bank > 2 || !old->length ||
                                     old->length > DB_LIMIT || old->length % BLOCK))) return false;
    unsigned bank = old && old->bank == 1 ? 2 : 1;
    Banks b = {.destination = address(slot, bank)};
    if (old) {
        b.source = address(slot, old->bank);
        b.length = old->length;
        uint8_t digest[PACKAGE_DIGEST];
        if (!digest_bank(b.source, b.length, digest) || memcmp(digest, old->digest, sizeof digest)) return false;
    }
    DbFile file = {&b, b.length, bank_read, bank_write};
    if (!erase_used(b.destination, DB_LIMIT) ||
        !db_write_page(&file, old ? &old->schema : NULL, &ref->schema, page, rows, prior->data) ||
        !file.length || file.length % BLOCK) return false;
    uint8_t block[BLOCK];
    for (unsigned i = 0; i < file.length; i += BLOCK) {
        if ((b.written >> (i / BLOCK)) & 1u) continue;
        if (!bank_read(&b, i, block, BLOCK) || !bank_write(&b, i, block, BLOCK)) return false;
    }
    if (!digest_bank(b.destination, file.length, ref->digest)) return false;
    ref->bank = bank;
    ref->length = file.length;
    return true;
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
    static const AppStore store = {read_bytes, get, put, erase, write_bytes, stage, load_page, stage_page};
    partition = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, 0x40, "apps");
    databases = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, 0x41, "appdb");
    return partition && partition->size == 2 * APP_COUNT * BANK_SIZE && databases &&
           databases->size == 2 * APP_COUNT * DB_BANK_BYTES ? &store : NULL;
}
