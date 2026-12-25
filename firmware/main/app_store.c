// SPDX-License-Identifier: MPL-2.0
#include "app_manager.h"
#include "secure_store.h"
#include "esp_partition.h"
#include "nvs.h"
#include "psa/crypto.h"
#include <string.h>

static const esp_partition_t *partition, *databases, *blocks;

// Format 4 stores the database reference in place of the RAM data window.
// Old 276-byte records remain readable. Zones 3 and 4 append a 64-byte map.
static size_t record_size(const AppRecord *wire)
{
    if (wire->format == RECORD_SQLITE) {
        bool mapped = wire->data[offsetof(DbRef, bank)] >= 3;
        return offsetof(AppRecord, data) + (mapped ? sizeof(DbRef) : offsetof(DbRef, blocks));
    }
    if (wire->format == RECORD_PRIVATE) return offsetof(AppRecord, database);
    return wire->format == ABI_EVENTS ? offsetof(AppRecord, data) : offsetof(AppRecord, state);
}

static unsigned legacy_base(unsigned slot, unsigned bank)
{
    return (2 * slot + bank - 1) * DB_BANK_BYTES;
}

static unsigned zone_base(unsigned slot, unsigned bank)
{
    return (2 * slot + bank - 3) * DB_ZONE_BYTES;
}

static unsigned file_size(const DbRef *ref)
{
    return !ref ? 0 : ref->bank <= 2 ? ref->length : ref->length * DB_BLOCK;
}

// Protected zones use 93 authenticated records, with a 12-byte nonce and
// 16-byte tag per physical block. Logical capacity stays at 64 blocks.
static unsigned zone_capacity(void) { return DB_ZONE_BYTES / stored_size(DB_BLOCK); }

static bool valid_ref(const DbRef *ref)
{
    if (!ref->bank || ref->bank > 4 || !ref->length || !db_valid(&ref->schema)) return false;
    if (ref->bank <= 2) return !secure_store_enabled() && !ref->cursor && ref->length <= DB_BANK_BYTES && !(ref->length % DB_BLOCK);
    if (ref->length > DB_BLOCKS || ref->cursor > zone_capacity()) return false;
    bool seen[DB_ZONE_BLOCKS] = {false};
    for (unsigned i = 0; i < DB_BLOCKS; i++) {
        unsigned n = ref->blocks[i];
        if (i >= ref->length) {
            if (n) return false;
        } else {
            if (n >= ref->cursor || seen[n]) return false;
            seen[n] = true;
        }
    }
    return true;
}

static bool is_blank(const esp_partition_t *p, unsigned at, unsigned size, bool *blank)
{
    uint32_t chunk[64];
    *blank = false;
    for (unsigned i = 0; i < size; i += sizeof chunk) {
        size_t n = size - i < sizeof chunk ? size - i : sizeof chunk;
        if (esp_partition_read(p, at+i, chunk, n) != ESP_OK) return false;
        for (unsigned j = 0; j < n / sizeof *chunk; j++)
            if (chunk[j] != UINT32_MAX) return true;
    }
    *blank = true;
    return true;
}

static bool erase_used(const esp_partition_t *p, unsigned start, unsigned length)
{
    enum { SECTOR = 4096 };
    for (unsigned at = start; at < start + length; at += SECTOR) {
        bool blank;
        if (!is_blank(p, at, SECTOR, &blank)) return false;
        if (blank) continue;
        if (esp_partition_erase_range(p, at, SECTOR) != ESP_OK) return false;
        db_erased += SECTOR;
    }
    return true;
}

// The committed map remains immutable. 'changed' covers blocks appended by
// this transaction, 'here' the subset already in the destination zone. They
// differ only if a transaction crossed the end of a zone.
typedef struct {
    unsigned slot;
    const DbRef *old;
    DbRef *next;
    uint64_t changed, here;
} Transaction;

static bool read_file(void *context, unsigned offset, void *bytes, unsigned size)
{
    const Transaction *tx = context;
    if (offset > DB_FILE_BYTES || size > DB_FILE_BYTES - offset) return false;
    while (size) {
        unsigned i = offset / DB_BLOCK, within = offset % DB_BLOCK;
        uint64_t bit = UINT64_C(1) << i;
        unsigned n = DB_BLOCK - within;
        if (n > size) n = size;
        bool staged = (tx->changed & bit) != 0;
        if (!staged && offset+n > file_size(tx->old)) return false;
        const DbRef *map = staged ? tx->next : tx->old;
        unsigned bank = tx->here & bit ? tx->next->bank : tx->old->bank;
        const esp_partition_t *part = bank <= 2 ? databases : blocks;
        unsigned at = bank <= 2 ? legacy_base(tx->slot, bank) + offset :
            zone_base(tx->slot, bank) + map->blocks[i] * stored_size(DB_BLOCK) + within;
        if (secure_store_enabled()) {
            uint8_t block[DB_BLOCK];
            if (bank <= 2 || !secure_read(part, at - within, i, block, sizeof block)) return false;
            memcpy(bytes, block + within, n);
        } else if (esp_partition_read(part, at, bytes, n) != ESP_OK) return false;
        bytes = (uint8_t *)bytes + n;
        offset += n;
        size -= n;
    }
    return true;
}

static bool digest_file(unsigned slot, const DbRef *ref, uint8_t *digest)
{
    Transaction tx = {.slot = slot, .old = ref};
    psa_hash_operation_t op = PSA_HASH_OPERATION_INIT;
    if (psa_hash_setup(&op, PSA_ALG_SHA_256) != PSA_SUCCESS) return false;
    uint8_t chunk[256];
    bool ok = true;
    for (unsigned at = 0; ok && at < file_size(ref); at += sizeof chunk)
        ok = read_file(&tx, at, chunk, sizeof chunk) &&
             psa_hash_update(&op, chunk, sizeof chunk) == PSA_SUCCESS;
    size_t n;
    ok = ok && psa_hash_finish(&op, digest, PACKAGE_DIGEST, &n) == PSA_SUCCESS && n == PACKAGE_DIGEST;
    if (!ok) psa_hash_abort(&op);
    return ok;
}

static bool verified(unsigned slot, const DbRef *ref)
{
    uint8_t digest[PACKAGE_DIGEST];
    return valid_ref(ref) && digest_file(slot, ref, digest) && !memcmp(digest, ref->digest, sizeof digest);
}

static bool load_page(unsigned slot, const DbRef *ref, unsigned page, uint8_t *rows)
{
    if (slot >= APP_COUNT || !valid_ref(ref)) return false;
    Transaction tx = {.slot = slot, .old = ref};
    DbFile file = {&tx, file_size(ref), read_file, NULL};
    return db_read_page(&file, &ref->schema, page, rows);
}

static bool load_database(unsigned slot, AppRecord *record)
{
    DbRef *ref = &record->database;
    memcpy(ref, record->data, sizeof *ref);
    return slot < APP_COUNT && verified(slot, ref) && load_page(slot, ref, 0, record->data);
}

// Never reuse a programmed location. After an interrupted checkpoint there
// may be unreferenced blocks past the last committed cursor. Skip them.
static bool append(Transaction *tx, unsigned index, const uint8_t *bytes)
{
    DbRef *next = tx->next;
    for (;;) {
        if (next->cursor == zone_capacity()) {
            if (!tx->old || tx->old->bank != next->bank) return false;
            next->bank = 7 - next->bank;
            next->cursor = 0;
            tx->here = 0;
            if (!erase_used(blocks, zone_base(tx->slot, next->bank), DB_ZONE_BYTES)) return false;
            db_rotations++;
        }
        unsigned physical = next->cursor++;
        unsigned at = zone_base(tx->slot, next->bank) + physical * stored_size(DB_BLOCK);
        bool blank;
        if (!is_blank(blocks, at, stored_size(DB_BLOCK), &blank)) return false;
        if (!blank) continue;
        if (!secure_write(blocks, at, index, bytes, DB_BLOCK)) return false;
        db_programmed += stored_size(DB_BLOCK);
        uint8_t check[DB_BLOCK];
        if (!secure_read(blocks, at, index, check, sizeof check) ||
            memcmp(check, bytes, sizeof check)) return false;
        next->blocks[index] = physical;
        tx->changed |= UINT64_C(1) << index;
        tx->here |= UINT64_C(1) << index;
        return true;
    }
}

static bool write_file(void *context, unsigned offset, const void *bytes, unsigned size)
{
    Transaction *tx = context;
    if (offset % DB_BLOCK || offset >= DB_FILE_BYTES || size != DB_BLOCK) return false;
    unsigned index = offset / DB_BLOCK;
    if (tx->changed & (UINT64_C(1) << index)) return false;
    if (offset < file_size(tx->old)) {
        uint8_t chunk[256];
        for (unsigned i = 0; i < DB_BLOCK; i += sizeof chunk) {
            if (!read_file(tx, offset+i, chunk, sizeof chunk)) return false;
            if (memcmp(chunk, (const uint8_t *)bytes+i, sizeof chunk)) return append(tx, index, bytes);
        }
        return true;
    }
    return append(tx, index, bytes);
}

static bool stage_page(unsigned slot, const AppRecord *prior, DbRef *ref, unsigned page, const uint8_t *rows)
{
    const DbRef *old = prior->format == RECORD_SQLITE ? &prior->database : NULL;
    if (slot >= APP_COUNT || (old && !verified(slot, old))) return false;
    Transaction tx = {.slot = slot, .old = old, .next = ref};
    if (old && old->bank >= 3) {
        ref->bank = old->bank;
        ref->cursor = old->cursor;
        memcpy(ref->blocks, old->blocks, DB_BLOCKS);
    } else {
        ref->bank = 3;
        ref->cursor = 0;
        if (!erase_used(blocks, zone_base(slot, 3), DB_ZONE_BYTES)) return false;
    }
    DbFile file = {&tx, file_size(old), read_file, write_file};
    if (!db_write_page(&file, old ? &old->schema : NULL, &ref->schema, page, rows, prior->data) ||
        !file.length || file.length > DB_FILE_BYTES || file.length % DB_BLOCK) return false;
    ref->length = file.length / DB_BLOCK;
    // On promotion or rotation pack only the live pages into the fresh zone.
    // The usual append keeps the old offsets for every unchanged block.
    if (!old || old->bank != ref->bank) {
        uint8_t block[DB_BLOCK];
        for (unsigned i = 0; i < ref->length; i++) {
            if (tx.here & (UINT64_C(1) << i)) continue;
            if (!read_file(&tx, i * DB_BLOCK, block, DB_BLOCK) || !append(&tx, i, block)) return false;
        }
    }
    memset(ref->blocks + ref->length, 0, DB_BLOCKS - ref->length);
    return valid_ref(ref) && digest_file(slot, ref, ref->digest);
}

static bool read_bytes(size_t offset, uint8_t *bytes, size_t size)
{
    return esp_partition_read(partition, offset, bytes, size) == ESP_OK;
}

static bool raw_get(unsigned slot, AppRecord *record, bool *found)
{
    char key[] = {'s', (char)('0' + slot), 0};
    nvs_handle_t handle;
    if (slot >= APP_COUNT) return false;
    *record = (AppRecord){0};
    size_t size = sizeof *record;
    esp_err_t err = nvs_open("app_store", NVS_READONLY, &handle);
    if (err == ESP_OK) {
        err = secure_get_blob(handle, "app_store", key, record, &size);
        nvs_close(handle);
    }
    // A corrupted selector must quarantine just this slot. An inconsistent
    // length may not grant access to either a legacy bank or a mapped zone.
    if (err == ESP_OK && record->format == RECORD_SQLITE &&
        size >= offsetof(AppRecord, data) && size != record_size(record)) {
        record->data[offsetof(DbRef, bank)] = 0;
        *found = true;
        return true;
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
    unsigned previous = 0;
    bool found;
    if (record->format == RECORD_SQLITE) {
        if (!valid_ref(&record->database) || !raw_get(slot, &saved, &found)) return false;
        if (found && saved.format == RECORD_SQLITE) previous = saved.data[offsetof(DbRef, bank)];
        memcpy(wire.data, &record->database, sizeof record->database);
    }
    if (nvs_open("app_store", NVS_READWRITE, &handle) != ESP_OK) return false;
    size_t size = record_size(&wire);
    bool ok = secure_set_blob(handle, "app_store", key, &wire, size) == ESP_OK && nvs_commit(handle) == ESP_OK;
    nvs_close(handle);
    if (!ok || !raw_get(slot, &saved, &found) || !found || memcmp(&saved, &wire, size)) return false;
    // The new reference or removal marker is durable. Retire old contents.
    if (!record->bank) return (secure_store_enabled() || erase_used(databases, legacy_base(slot, 1), 2 * DB_BANK_BYTES)) &&
                              erase_used(blocks, zone_base(slot, 3), 2 * DB_ZONE_BYTES);
    if (previous && previous != record->database.bank) {
        if (previous <= 2) return !secure_store_enabled() && erase_used(databases, legacy_base(slot, 1), 2 * DB_BANK_BYTES);
        if (previous <= 4) return erase_used(blocks, zone_base(slot, previous), DB_ZONE_BYTES);
    }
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
    static const AppStore store = {read_bytes, get, put, erase, write_bytes, load_page, stage_page};
    partition = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, 0x40, "apps");
    databases = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, 0x41, "appdb");
    blocks = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, 0x42, "appblocks");
    return blocks && blocks->size == 2 * APP_COUNT * DB_ZONE_BYTES && partition && partition->size == 2 * APP_COUNT * BANK_SIZE && databases &&
           databases->size == 2 * APP_COUNT * DB_BANK_BYTES ? &store : NULL;
}
