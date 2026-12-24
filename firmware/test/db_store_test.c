// SPDX-License-Identifier: MPL-2.0
// Real app_store and SQLite, with injectable host-side flash and NVS failures.
#include "app_manager.h"
#include "esp_partition.h"
#include "nvs.h"
#include "psa/crypto.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

static uint8_t flash[APP_COUNT][2][DB_BANK_BYTES];
static const esp_partition_t apps = {APP_COUNT * 2 * BANK_SIZE}, db = {sizeof flash};
static bool fail_write, fail_read, fail_commit;
static struct Blob { uint8_t bytes[sizeof(AppRecord)]; size_t size; } records[APP_COUNT], pending;
static unsigned target;

const esp_partition_t *esp_partition_find_first(int type, int subtype, const char *label)
{
    assert(type == ESP_PARTITION_TYPE_DATA);
    if (subtype == 0x40 && !strcmp(label, "apps")) return &apps;
    assert(subtype == 0x41 && !strcmp(label, "appdb"));
    return &db;
}

static uint8_t *range(const esp_partition_t *partition, size_t at, size_t size)
{
    assert(partition == &db && at <= sizeof flash && size <= sizeof flash - at);
    return (uint8_t *)flash + at;
}

int esp_partition_read(const esp_partition_t *p, size_t at, void *data, size_t size)
{
    if (fail_read) return -1;
    memcpy(data, range(p, at, size), size);
    return ESP_OK;
}

int esp_partition_write(const esp_partition_t *p, size_t at, const void *data, size_t size)
{
    memcpy(range(p, at, size), data, fail_write ? size / 2 : size);
    return fail_write ? -1 : ESP_OK;
}

static unsigned sectors;
int esp_partition_erase_range(const esp_partition_t *p, size_t at, size_t size)
{
    assert(!(at % 4096) && !(size % 4096));
    sectors += size / 4096;
    memset(range(p, at, size), 0xff, size);
    return ESP_OK;
}

static unsigned slot(const char *key)
{
    assert(key[0] == 's' && key[1] >= '0' && key[1] < '0' + APP_COUNT && !key[2]);
    return (unsigned)(key[1] - '0');
}

int nvs_open(const char *name, int mode, nvs_handle_t *handle)
{
    assert(!strcmp(name, "app_store"));
    *handle = mode;
    return ESP_OK;
}

int nvs_get_blob(nvs_handle_t handle, const char *key, void *out, size_t *size)
{
    const struct Blob *b = &records[slot(key)];
    assert(handle == NVS_READONLY && b->size <= *size);
    if (!b->size) return ESP_ERR_NVS_NOT_FOUND;
    *size = b->size;
    memcpy(out, b->bytes, b->size);
    return ESP_OK;
}

int nvs_set_blob(nvs_handle_t handle, const char *key, const void *data, size_t size)
{
    assert(handle == NVS_READWRITE && size <= sizeof pending.bytes);
    target = slot(key);
    pending.size = size;
    memcpy(pending.bytes, data, size);
    return ESP_OK;
}

int nvs_commit(nvs_handle_t handle)
{
    assert(handle == NVS_READWRITE && pending.size);
    if (fail_commit) return -1;
    records[target] = pending;
    return ESP_OK;
}

void nvs_close(nvs_handle_t handle)
{
    if (handle == NVS_READWRITE) pending.size = 0;
}

// Test double for detecting the injected single-byte fault. The firmware uses PSA.
int psa_hash_compute(int type, const uint8_t *bytes, size_t size, uint8_t *out, size_t cap, size_t *length)
{
    assert(type == PSA_ALG_SHA_256 && cap == PACKAGE_DIGEST);
    memset(out, 0, cap);
    for (size_t i = 0; i < size; i++) out[i % cap] ^= bytes[i];
    *length = cap;
    return PSA_SUCCESS;
}

bool package_matches(const uint8_t *bytes, size_t size, const uint8_t *pin)
{
    uint8_t digest[PACKAGE_DIGEST];
    size_t n;
    return psa_hash_compute(PSA_ALG_SHA_256, bytes, size, digest, sizeof digest, &n) == PSA_SUCCESS &&
           !memcmp(digest, pin, n);
}

static AppRecord load(unsigned index)
{
    bool found;
    AppRecord restored;
    assert(app_store_init()->get(index, &restored, &found) && found);
    return restored;
}

int main(void)
{
    memset(flash, 0xff, sizeof flash);
    const AppStore *store = app_store_init();
    const size_t legacy[] = {0, 72, 76, 588};
    for (unsigned format = 1; format <= 3; format++) {
        AppRecord r = {.format = format, .bank = 1, .id = "previous", .state = 17, .data = {99}};
        assert(store->put(0, &r) && records[0].size == legacy[format]);
        AppRecord restored = load(0);
        assert(!memcmp(&r, &restored, legacy[format]));
        assert(restored.state == (format >= 2 ? 17u : 0u));
        assert(restored.data[0] == (format == 3 ? 99 : 0));
    }

    AppRecord a = {.format = RECORD_SQLITE, .bank = 1, .id = "one", .data = {42},
        .database.schema = {"SQL1", 1, 8, {0}, "history", {{"total", 1}}, {0}}};
    AppRecord b = a;
    strcpy(b.id, "two");
    b.data[0] = 77;
    assert(store->stage(2, &a.database, a.data) && store->put(2, &a));
    assert(store->stage(3, &b.database, b.data) && store->put(3, &b));
    assert(records[2].size == 76 + sizeof(DbRef));
    assert(!sectors); // Both initial writes went to blank flash.
    assert(load(2).data[0] == 42 && load(3).data[0] == 77);

    // Migrate to a second table. Failed writes and commits must retain both
    // the SQL1 reference and its data, including after a fresh load.
    const uint8_t sql2[sizeof(DbSchema)] = {
        'S','Q','L','2', 2,2,0,0,
        1,8,1, 'h','i','s','t','o','r','y',0, 1,'t','o','t','a','l',0,
        2,1,1, 's','t','a','t','s',0, 2,'c','o','u','n','t',0
    };
    memcpy(&a.database.schema, sql2, sizeof sql2);
    assert(db_compatible(&b.database.schema, &a.database.schema));
    a.data[8] = 1;
    a.data[0] = 50;
    fail_write = true;
    assert(!store->stage(2, &a.database, a.data));
    fail_write = false;
    assert(load(2).data[0] == 42);
    fail_read = true;
    assert(!store->stage(2, &a.database, a.data));
    fail_read = false;
    assert(load(2).data[0] == 42);
    assert(store->stage(2, &a.database, a.data));
    assert(load(2).data[0] == 42);
    fail_commit = true;
    assert(!store->put(2, &a));
    fail_commit = false;
    assert(load(2).data[0] == 42 && load(3).data[0] == 77);
    AppRecord previous = load(2);
    assert(previous.data[8] == 0 && !memcmp(previous.database.schema.magic, "SQL1", 4));
    unsigned before_retire = sectors;
    assert(store->put(2, &a) && load(2).data[0] == 50);
    assert(sectors == before_retire + 1);
    AppRecord migrated = load(2);
    assert(migrated.data[8] == 1 && !memcmp(&migrated.database.schema, sql2, sizeof sql2));
    assert(db_query(&migrated.database.schema, migrated.data, 1, 0, 0, 1, 0) == 1);

    // Damage an active bank. Keep the ID reserved but expose no data.
    flash[2][a.database.bank - 1][256] ^= 1;
    AppRecord damaged = load(2);
    assert(!strcmp(damaged.id, "one") && !damaged.database.bank);
    assert(!memcmp(damaged.data, (uint8_t[DB_VIEW]){0}, DB_VIEW));
    assert(store->put(2, &(AppRecord){.format = 1}) && !load(2).bank);
    for (size_t i = 0; i < sizeof flash[2]; i++) assert(((uint8_t *)flash[2])[i] == 0xff);
    assert(load(3).data[0] == 77);
    puts("PASS SQLite flash, SQL2 migration, NVS recovery, legacy records, app isolation, corruption and removal");
}
