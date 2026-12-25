// SPDX-License-Identifier: MPL-2.0
// Exercise the real NVS migration, SQLite image and both Core validators.
#include "core.h"
#include "organizer_store.h"
#include "esp_partition.h"
#include "nvs.h"
#include "psa/crypto.h"
#include "sqlite3.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

static uint8_t bytes[131072], legacy[AGENDA_BYTES], reference[36], pending[36];
static const esp_partition_t flash = {sizeof bytes};
static size_t old_length, ref_length;
static unsigned writes, commits;
static bool power_cut, fail_commit, fail_readback;
static const uint8_t blank[32 * 96];

const esp_partition_t *esp_partition_find_first(int type, int subtype, const char *name)
{
    assert(type == ESP_PARTITION_TYPE_DATA && subtype == 0x43 && !strcmp(name, "organizer"));
    return &flash;
}

int esp_partition_read(const esp_partition_t *p, size_t at, void *out, size_t n)
{
    assert(p == &flash && at + n <= sizeof bytes);
    memcpy(out, bytes + at, n);
    return ESP_OK;
}

int esp_partition_write(const esp_partition_t *p, size_t at, const void *in, size_t n)
{
    assert(p == &flash && at % 16384 == 0 && n <= 16384 && at+n <= sizeof bytes);
    assert(n >= 1024 && !memcmp(in, "SQLite format 3", 16));
    for (size_t i = 0; i < n; ++i) assert(bytes[at+i] == 255);
    ++writes;
    memcpy(bytes + at, in, power_cut ? n / 2 : n);
    return power_cut ? -1 : ESP_OK;
}

int esp_partition_erase_range(const esp_partition_t *p, size_t at, size_t n)
{
    assert(p == &flash && at % 16384 == 0 && n == 16384 && at+n <= sizeof bytes);
    if (ref_length && reference[1] >= 1 && reference[1] <= 8)
        assert(at != (reference[1] - 1u) * 16384);
    memset(bytes + at, 255, n);
    return ESP_OK;
}

int nvs_open(const char *ns, int mode, nvs_handle_t *handle)
{
    assert(!strcmp(ns, "calendar"));
    *handle = mode;
    return ESP_OK;
}

int nvs_get_blob(nvs_handle_t h, const char *key, void *out, size_t *n)
{
    assert(!strcmp(key, "organizer_v1") || !strcmp(key, "agenda_v1"));
    if (h == NVS_READWRITE && fail_readback) return -1;
    const bool old = !strcmp(key, "agenda_v1");
    size_t length = old ? old_length : ref_length;
    if (!length) return ESP_ERR_NVS_NOT_FOUND;
    assert(*n >= length);
    *n = length;
    memcpy(out, old ? legacy : reference, length);
    return ESP_OK;
}

int nvs_set_blob(nvs_handle_t h, const char *key, const void *in, size_t n)
{
    assert(h == NVS_READWRITE && !strcmp(key, "organizer_v1") && n == sizeof pending);
    memcpy(pending, in, n);
    return ESP_OK;
}

int nvs_commit(nvs_handle_t h)
{
    assert(h == NVS_READWRITE);
    if (fail_commit) return -1;
    ++commits;
    ref_length = sizeof pending;
    memcpy(reference, pending, ref_length);
    return ESP_OK;
}
void nvs_close(nvs_handle_t h) { (void)h; }

// A fake detector for single-byte fault injection. Firmware uses PSA SHA-256.
int psa_hash_compute(int alg, const uint8_t *src, size_t size, uint8_t *out, size_t cap, size_t *n)
{
    assert(alg == PSA_ALG_SHA_256 && cap == 32);
    *n = cap;
    memset(out, 0, cap);
    for (size_t i = 0; i < size; ++i) out[i % cap] = (uint8_t)(out[i % cap] * 33 + src[i]);
    return PSA_SUCCESS;
}

static void reset(void)
{
    memset(bytes, 255, sizeof bytes);
    memset(legacy, 0, sizeof legacy);
    writes = commits = ref_length = old_length = 0;
    power_cut = fail_commit = fail_readback = false;
}

static void put(uint8_t *p, uint32_t v) { memcpy(p, &v, 4); }

int main(void)
{
    uint8_t rows[sizeof blank], restored[sizeof blank];
    const uint32_t date = tasc_minute((const uint8_t *)"2028-02-29 12:34");
    assert(date);
    reset();
    memset(rows, 1, sizeof rows);
    assert(!organizer_save(rows));
    assert(organizer_load(rows) && !memcmp(rows, blank, sizeof rows));
    assert(!writes && !commits);
    bytes[sizeof bytes - 1] = 0;
    assert(!organizer_load(rows) && !organizer_save(rows));
    assert(!writes && !commits);

    reset();
    old_length = AGENDA_BYTES - 1;
    assert(!organizer_load(rows));
    old_length = AGENDA_BYTES;
    uint8_t *last = legacy + 15 * ENTRY_BYTES;
    memcpy(last, "2028-02-29 12:34Lunch         ", 30);
    last[30] = 10;
    last[31] = 2;
    assert(!organizer_load(rows));
    assert(!writes && !commits);
    last[31] = 1;
    uint8_t original[AGENDA_BYTES];
    memcpy(original, legacy, sizeof legacy);
    power_cut = true;
    assert(!organizer_load(rows));
    assert(!organizer_save(rows) && writes == 1 && commits == 1);
    power_cut = false;
    assert(organizer_load(rows) && writes == 2 && commits == 2);
    memset(restored, 0, sizeof restored);
    uint8_t *row = restored + 15 * 96;
    put(row, date);
    row[4] = 1; row[5] = 10; row[6] = 1;
    memcpy(row + 8, "Lunch         ", 14);
    assert(!memcmp(rows, restored, sizeof rows));
    assert(!memcmp(legacy, original, sizeof legacy));
    assert(organizer_load(rows) && !memcmp(rows, restored, sizeof rows));
    assert(organizer_save(rows) && writes == 2 && commits == 2);
    assert(organizer_save(blank));
    assert(organizer_load(rows) && !memcmp(rows, blank, sizeof rows));
    assert(!memcmp(legacy, original, sizeof legacy));

    for (unsigned i = 0; i < 32; ++i) {
        row = rows + i * 96;
        row[4] = 1 + i % 4;
        put(row, row[4] == 3 ? 0 : date + i);
        row[5] = i % 2 ? 0 : 255;
        row[6] = i % 4;
        row[7] = row[4] == 3 ? 0 : i % 4;
        memset(row+8, 'A'+i%26, 79);
        memcpy(row+8, "Caffè ☕", sizeof("Caffè ☕")-1);
        put(row+88, date+i);
        put(row+92, date+i+1);
    }
    sqlite3_memory_highwater(1);
    for (unsigned i = 0; i < 10; ++i) {
        rows[6] = i % 2;
        assert(organizer_save(rows));
        assert(organizer_load(restored));
        assert(!memcmp(rows, restored, sizeof rows));
    }
    printf("32 full Organizer rows: SQLite peak %lld bytes, snapshot %u bytes\n",
           (long long)sqlite3_memory_highwater(0), reference[2] + reference[3] * 256);
    rows[87] = 'X';
    assert(!organizer_save(rows));
    rows[87] = 0;
    rows[8] = 0xc0;
    assert(!organizer_save(rows));
    rows[8] = 'C';
    rows[6] = 4;
    assert(!organizer_save(rows));
    rows[6] = 1;
    assert(!memcmp(rows, restored, sizeof rows));
    power_cut = true;
    assert(!organizer_save(blank));
    power_cut = false;
    assert(organizer_load(restored) && !memcmp(rows, restored, sizeof rows));
    fail_commit = true;
    assert(!organizer_save(blank) && !organizer_save(rows));
    fail_commit = false;
    assert(organizer_load(restored) && !memcmp(rows, restored, sizeof rows));
    fail_readback = true;
    assert(!organizer_save(blank) && !organizer_save(rows));
    fail_readback = false;
    assert(organizer_load(restored) && !memcmp(blank, restored, sizeof blank));
    unsigned before = writes;
    uint8_t *image = bytes + (reference[1]-1) * 16384;
    image[63] = 2; // SQLite user_version is big endian at byte 60.
    assert(!organizer_load(restored) && !organizer_save(rows));
    size_t n;
    assert(psa_hash_compute(PSA_ALG_SHA_256, image, reference[2] + reference[3] * 256,
                            reference + 4, 32, &n) == PSA_SUCCESS);
    assert(!organizer_load(restored) && !organizer_save(rows));
    reference[0] = 2;
    assert(!organizer_load(restored) && !organizer_save(rows));
    assert(writes == before);
    puts("PASS Organizer migration, SQLite roundtrip, rotation, atomic recovery and corruption refusal");
}
