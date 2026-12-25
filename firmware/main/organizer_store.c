// SPDX-License-Identifier: MPL-2.0
#include "organizer_store.h"
#include "secure_store.h"
#include "organizer.h"
#include "organizer_record.h"
#include "app_db.h"
#include "core.h"
#include "esp_partition.h"
#include "nvs.h"
#include "psa/crypto.h"
#include "sqlite3.h"
#include <stdlib.h>
#include <string.h>

enum { TITLE = 80, BANKS = 8, INITIALIZING = 255 };
typedef struct {
    uint8_t version, bank; // 1-based. INITIALIZING reserves the first bank during migration.
    uint16_t length;
    uint8_t digest[32];
} Reference;
_Static_assert(sizeof(Reference) == 36 && BANKS * DB_LIMIT == 0x20000, "Organizer storage layout");
static const esp_partition_t *partition;
static Reference active;
static bool ready;

static void put(uint8_t *bytes, uint32_t value)
{
    memcpy(bytes, &value, 4);
}

static size_t encode(uint8_t *image, const uint8_t *records)
{
    sqlite3 *db = db_open_image(image, 0);
    if (!db) return 0;
    sqlite3_stmt *stmt = NULL;
    const char *sql = "BEGIN; PRAGMA user_version=1; CREATE TABLE organizer("
        "slot INTEGER PRIMARY KEY,utc INTEGER,kind INTEGER,lead INTEGER,flags INTEGER,"
        "recurrence INTEGER,title TEXT,anchor INTEGER,ack_time INTEGER) STRICT";
    bool ok = sqlite3_exec(db, sql, NULL, NULL, NULL) == SQLITE_OK &&
              sqlite3_prepare_v2(db, "INSERT INTO organizer VALUES(?,?,?,?,?,?,?,?,?)", -1, &stmt, NULL) == SQLITE_OK;
    for (unsigned i = 0; ok && i < ORG_SLOTS; ++i) {
        const uint8_t *row = records + i * ORG_RECORD;
        if (!row[4]) {
            ok = !memcmp(row, (uint8_t[ORG_RECORD]){0}, ORG_RECORD);
            continue;
        }
        if (!org_valid_record(row)) { ok = false; break; }
        ok = sqlite3_bind_int(stmt, 1, i + 1) == SQLITE_OK &&
             sqlite3_bind_int64(stmt, 2, read32(row)) == SQLITE_OK;
        for (int j = 0; ok && j < 4; ++j) ok = sqlite3_bind_int(stmt, j+3, row[4+j]) == SQLITE_OK;
        ok = ok && sqlite3_bind_text(stmt, 7, (const char *)row + 8, -1, SQLITE_STATIC) == SQLITE_OK &&
             sqlite3_bind_int64(stmt, 8, read32(row+88)) == SQLITE_OK &&
             sqlite3_bind_int64(stmt, 9, read32(row+92)) == SQLITE_OK &&
             sqlite3_step(stmt) == SQLITE_DONE && sqlite3_reset(stmt) == SQLITE_OK;
    }
    sqlite3_finalize(stmt);
    sqlite3_int64 length = 0;
    if (!ok || sqlite3_exec(db, "COMMIT", NULL, NULL, NULL) != SQLITE_OK ||
        sqlite3_serialize(db, "main", &length, SQLITE_SERIALIZE_NOCOPY) != image ||
        length < DB_BLOCK || length > DB_LIMIT || length % DB_BLOCK) length = 0;
    sqlite3_close(db);
    return length;
}

static bool decode(uint8_t *image, size_t length, uint8_t *records)
{
    sqlite3 *db = db_open_image(image, length);
    if (!db) return false;
    sqlite3_stmt *stmt = NULL;
    bool ok = sqlite3_prepare_v2(db, "PRAGMA user_version", -1, &stmt, NULL) == SQLITE_OK &&
              sqlite3_step(stmt) == SQLITE_ROW && sqlite3_column_int64(stmt, 0) == 1;
    sqlite3_finalize(stmt);
    stmt = NULL;
    const char *sql = "SELECT slot,utc,kind,lead,flags,recurrence,title,anchor,ack_time "
                      "FROM organizer ORDER BY slot";
    ok = ok && sqlite3_prepare_v2(db, sql, -1, &stmt, NULL) == SQLITE_OK;
    unsigned last = 0;
    int rc = SQLITE_ERROR;
    while (ok && (rc = sqlite3_step(stmt)) == SQLITE_ROW) {
        uint32_t values[9] = {0};
        for (int j = 0; j < 9; ++j) {
            if (j == 6) continue;
            sqlite3_int64 value = sqlite3_column_int64(stmt, j);
            if (sqlite3_column_type(stmt, j) != SQLITE_INTEGER || value < 0 ||
                value > (j >= 2 && j <= 5 ? (sqlite3_int64)UINT8_MAX : UINT32_MAX)) ok = false;
            values[j] = value;
        }
        const unsigned slot = values[0];
        if (!ok || slot <= last || slot > ORG_SLOTS || !values[2] ||
            sqlite3_column_type(stmt, 6) != SQLITE_TEXT) { ok = false; break; }
        const unsigned char *name = sqlite3_column_text(stmt, 6);
        int n = sqlite3_column_bytes(stmt, 6);
        if (!name || n <= 0 || n >= TITLE || memchr(name, 0, n)) { ok = false; break; }
        uint8_t *row = records + (slot - 1) * ORG_RECORD;
        put(row, values[1]);
        for (int j = 0; j < 4; ++j) row[4+j] = values[2+j];
        memcpy(row + 8, name, n);
        put(row + 88, values[7]);
        put(row + 92, values[8]);
        ok = org_valid_record(row);
        last = slot;
    }
    sqlite3_finalize(stmt);
    sqlite3_close(db);
    return ok && rc == SQLITE_DONE;
}

static bool read_blob(const char *key, void *out, size_t size, bool *found)
{
    nvs_handle_t handle;
    esp_err_t error = nvs_open("calendar", NVS_READONLY, &handle);
    size_t n = size;
    if (error == ESP_OK) {
        error = secure_get_blob(handle, "calendar", key, out, &n);
        nvs_close(handle);
    }
    *found = error == ESP_OK;
    return error == ESP_ERR_NVS_NOT_FOUND || (*found && n == size);
}

static bool commit(const Reference *ref)
{
    nvs_handle_t handle;
    Reference stored;
    size_t size = sizeof stored;
    ready = false;
    if (nvs_open("calendar", NVS_READWRITE, &handle) != ESP_OK) return false;
    bool ok = secure_set_blob(handle, "calendar", "organizer_v1", ref, sizeof *ref) == ESP_OK &&
              nvs_commit(handle) == ESP_OK &&
              secure_get_blob(handle, "calendar", "organizer_v1", &stored, &size) == ESP_OK &&
              size == sizeof stored && !memcmp(ref, &stored, size);
    nvs_close(handle);
    if (ok) active = *ref;
    ready = ok;
    return ok;
}

static bool hash(const uint8_t *image, size_t length, uint8_t *digest)
{
    size_t size = 0;
    return psa_hash_compute(PSA_ALG_SHA_256, image, length, digest, 32, &size) == PSA_SUCCESS && size == 32;
}

static bool read_snapshot(const Reference *ref, uint8_t *image)
{
    uint8_t digest[32];
    return stored_size(ref->length) <= DB_LIMIT &&
           secure_read(partition, (ref->bank - 1) * DB_LIMIT, ref->bank, image, ref->length) &&
           hash(image, ref->length, digest) && !memcmp(digest, ref->digest, sizeof digest);
}

bool organizer_save(const uint8_t *records)
{
    if (!ready || !records) return false;
    uint8_t *image = calloc(1, DB_LIMIT + DB_PADDING);
    if (!image) return false;
    Reference next = {.version = 1, .bank = active.bank == INITIALIZING ? 1 : active.bank % BANKS + 1, .length = encode(image, records)};
    bool ok = next.length && stored_size(next.length) <= DB_LIMIT && hash(image, next.length, next.digest);
    if (ok && !active.bank) {
        // Reserve erased space before any flash write. Power loss during first
        // import can then be retried without mistaking arbitrary bytes for ours.
        ok = commit(&(Reference){.version = 1, .bank = INITIALIZING});
    }
    if (ok && active.bank != INITIALIZING && next.length == active.length &&
        !memcmp(active.digest, next.digest, sizeof next.digest)) {
        ok = read_snapshot(&active, image);
    } else if (ok) {
        unsigned base = (next.bank - 1) * DB_LIMIT;
        ok = esp_partition_erase_range(partition, base, DB_LIMIT) == ESP_OK &&
             secure_write(partition, base, next.bank, image, next.length) &&
             read_snapshot(&next, image) && commit(&next);
    }
    free(image);
    return ok;
}

static bool erased(void)
{
    uint32_t data[128];
    for (unsigned i = 0; i < partition->size; i += sizeof data) {
        if (esp_partition_read(partition, i, data, sizeof data) != ESP_OK) return false;
        for (unsigned j = 0; j < 128; ++j) if (data[j] != UINT32_MAX) return false;
    }
    return true;
}

static bool restore(uint8_t *records)
{
    bool found;
    if (!read_blob("organizer_v1", &active, sizeof active, &found)) return false;
    if (found) {
        if (active.version != 1) return false;
        if (active.bank != INITIALIZING) {
            if (!active.bank || active.bank > BANKS || !active.length ||
                active.length > DB_LIMIT || active.length % DB_BLOCK) return false;
            uint8_t *image = calloc(1, active.length + DB_PADDING);
            if (!image) return false;
            bool ok = read_snapshot(&active, image) && decode(image, active.length, records);
            free(image);
            return ok;
        }
        const Reference pending = {.version = 1, .bank = INITIALIZING};
        if (memcmp(&active, &pending, sizeof pending)) return false;
    } else if (!erased()) return false;
    uint8_t legacy[AGENDA_BYTES] = {0};
    if (!read_blob("agenda_v1", legacy, sizeof legacy, &found)) return false;
    if (!found) return true;
    if (tasc_agenda(AGENDA_CHECK, legacy, 0, NULL, 0)) return false;
    for (unsigned i = 0; i < AGENDA_SLOTS; ++i) {
        const uint8_t *old = legacy + i * ENTRY_BYTES;
        if (!*old) continue;
        uint8_t *row = records + i * ORG_RECORD;
        put(row, tasc_minute(old));
        row[4] = 1;
        row[5] = old[30];
        row[6] = old[31];
        memcpy(row + 8, old + 16, 14);
    }
    ready = true;
    return organizer_save(records);
}

bool organizer_load(uint8_t *records)
{
    ready = false;
    active = (Reference){0};
    partition = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, 0x43, "organizer");
    if (!records || !partition || partition->size != BANKS * DB_LIMIT) return false;
    memset(records, 0, ORG_BYTES);
    ready = restore(records);
    if (!ready) memset(records, 0, ORG_BYTES);
    return ready;
}
