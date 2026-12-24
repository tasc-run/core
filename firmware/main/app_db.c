// SPDX-License-Identifier: MPL-2.0
#include "app_db.h"
#include "sqlite3.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef ESP_PLATFORM
#include "esp_system.h"
#include "esp_random.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#endif

// memdb requires a base VFS even though the only database is deserialized
// in memory. Refuse all disk opens, including temporary files.
static int no_open(sqlite3_vfs *v, const char *path, sqlite3_file *f, int flags, int *out)
{
    (void)v; (void)path; (void)flags; (void)out;
    f->pMethods = NULL;
    return SQLITE_CANTOPEN;
}

static int entropy(sqlite3_vfs *v, int n, char *out)
{
    (void)v;
#ifdef ESP_PLATFORM
    esp_fill_random(out, n);
#else
    memset(out, 0, n);
#endif
    return n;
}

int sqlite3_os_init(void)
{
    static sqlite3_vfs vfs = {.iVersion = 1, .szOsFile = sizeof(sqlite3_file), .mxPathname = 32,
                              .zName = "tasc", .xOpen = no_open, .xRandomness = entropy};
    return sqlite3_vfs_register(&vfs, 1);
}
int sqlite3_os_end(void) { return SQLITE_OK; }

static bool zero(const void *src, size_t size)
{
    const uint8_t *p = src;
    for (size_t i = 0; i < size; i++) if (p[i]) return false;
    return true;
}

static bool identifier(const char *s)
{
    if (!s[0] || s[15] || !strncmp(s, "sqlite_", 7)) return false;
    for (unsigned i = 0; i < 16; ++i) {
        char c = s[i];
        if (!c) return zero(s+i, 16-i);
        if ((c < 'a' || c > 'z') && !(i && (c == '_' || (c >= '0' && c <= '9')))) return false;
    }
    return false;
}

static const unsigned widths[] = {0, 1, 4, 8};
static unsigned stride(const DbSchema *s)
{
    unsigned width = 0;
    for (unsigned i = 0; i < s->count; i++) width += widths[s->columns[i].type];
    return width;
}

bool db_valid(const DbSchema *s)
{
    if (!s || memcmp(s->magic, "SQL1", 4) || !s->count || s->count > 8 || !s->rows ||
        s->rows > 64 || !zero(s->reserved, 2) || !zero(s->tail, 4) || !identifier(s->table)) return false;
    for (unsigned i = 0; i < 8; i++) {
        const char *name = s->columns[i].name;
        if (i >= s->count) {
            if (!zero(&s->columns[i], sizeof s->columns[i])) return false;
            continue;
        }
        if (!identifier(name) || !strcmp(name, "position") ||
            !s->columns[i].type || s->columns[i].type > 3) return false;
        for (unsigned j = 0; j < i; j++) if (!strcmp(name, s->columns[j].name)) return false;
    }
    return stride(s) * s->rows <= DB_VIEW;
}

// The SDK describes a table. Only these statements run, and all values are
// bound as integers. No SQL, handles or slot numbers cross the guest boundary.
static bool write_rows(sqlite3 *db, const DbSchema *s, const uint8_t *rows)
{
    char sql[512];
    int n = snprintf(sql, sizeof sql, "CREATE TABLE \"%s\"(position INTEGER PRIMARY KEY", s->table);
    for (unsigned i = 0; i < s->count; i++)
        n += snprintf(sql+n, sizeof sql-n, ",\"%s\" INTEGER NOT NULL", s->columns[i].name);
    strcpy(sql+n, ") STRICT");
    if (sqlite3_exec(db, "BEGIN", NULL, NULL, NULL) != SQLITE_OK ||
        sqlite3_exec(db, sql, NULL, NULL, NULL) != SQLITE_OK) return false;
    n = snprintf(sql, sizeof sql, "INSERT INTO \"%s\" VALUES(?", s->table);
    for (unsigned i = 0; i < s->count; i++) { sql[n++] = ','; sql[n++] = '?'; }
    strcpy(sql+n, ")");
    sqlite3_stmt *stmt = NULL;
    if (sqlite3_prepare_v2(db, sql, -1, &stmt, NULL) != SQLITE_OK) return false;
    unsigned width = stride(s);
    bool ok = true;
    for (unsigned i = 0; ok && i < s->rows; ++i) {
        const uint8_t *row = rows + i * width;
        if (zero(row, width)) continue;
        ok = sqlite3_bind_int(stmt, 1, i) == SQLITE_OK;
        for (unsigned j = 0; ok && j < s->count; j++) {
            unsigned size = widths[s->columns[j].type];
            uint64_t bits = 0;
            for (unsigned k = 0; k < size; k++) bits |= (uint64_t)*row++ << (8*k);
            int64_t value = size == 4 ? (int32_t)bits : (int64_t)bits;
            ok = sqlite3_bind_int64(stmt, j+2, value) == SQLITE_OK;
        }
        ok = ok && sqlite3_step(stmt) == SQLITE_DONE && sqlite3_reset(stmt) == SQLITE_OK;
    }
    sqlite3_finalize(stmt);
    return ok && sqlite3_exec(db, "COMMIT", NULL, NULL, NULL) == SQLITE_OK;
}

static bool read_rows(sqlite3 *db, const DbSchema *s, uint8_t *rows)
{
    char sql[64];
    snprintf(sql, sizeof sql, "SELECT * FROM \"%s\" ORDER BY position", s->table);
    sqlite3_stmt *stmt = NULL;
    if (sqlite3_prepare_v2(db, sql, -1, &stmt, NULL) != SQLITE_OK) return false;
    bool ok = sqlite3_column_count(stmt) == 1 + s->count;
    int rc = SQLITE_ERROR, last = -1;
    unsigned width = stride(s);
    memset(rows, 0, DB_VIEW);
    while (ok && (rc = sqlite3_step(stmt)) == SQLITE_ROW) {
        int64_t index = sqlite3_column_int64(stmt, 0);
        if (index <= last || index >= s->rows) { ok = false; break; }
        last = (int)index;
        uint8_t *row = rows + index * width;
        for (unsigned j = 0; j < s->count; j++) {
            unsigned size = widths[s->columns[j].type];
            int64_t value = sqlite3_column_int64(stmt, j+1);
            if (sqlite3_column_type(stmt, j+1) != SQLITE_INTEGER ||
                (size == 1 && (uint8_t)value != value) || (size == 4 && (int32_t)value != value)) {
                ok = false;
                break;
            }
            for (unsigned k = 0; k < size; k++) *row++ = (uint8_t)((uint64_t)value >> (8*k));
        }
    }
    sqlite3_finalize(stmt);
    return ok && rc == SQLITE_DONE;
}

static unsigned opens, writes, image_bytes;
static sqlite3 *open_image(uint8_t *image, size_t length)
{
    sqlite3 *db = NULL;
    // One short-lived connection at a time, plus the caller's fixed image.
    sqlite3_hard_heap_limit64(65536);
    if (sqlite3_open_v2(":memory:", &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE |
                        SQLITE_OPEN_MEMORY | SQLITE_OPEN_NOMUTEX, NULL) != SQLITE_OK ||
        sqlite3_deserialize(db, "main", image, length, DB_LIMIT, length ? SQLITE_DESERIALIZE_READONLY : 0) != SQLITE_OK) {
        sqlite3_close(db);
        return NULL;
    }
    opens++;
    sqlite3_db_config(db, SQLITE_DBCONFIG_DEFENSIVE, 1, NULL);
    sqlite3_limit(db, SQLITE_LIMIT_LENGTH, 4096);
    sqlite3_limit(db, SQLITE_LIMIT_SQL_LENGTH, 1024);
    return db;
}

size_t db_encode(const DbSchema *s, const uint8_t *rows, uint8_t *image)
{
    if (!db_valid(s) || !zero(rows + stride(s) * s->rows, DB_VIEW - stride(s) * s->rows)) return 0;
    sqlite3 *db = open_image(image, 0);
    if (!db) return 0;
    sqlite3_int64 length = 0;
    if (!write_rows(db, s, rows) ||
        sqlite3_serialize(db, "main", &length, SQLITE_SERIALIZE_NOCOPY) != image ||
        length <= 0 || length > DB_LIMIT) {
        printf("SQLite write error %d\n", sqlite3_errcode(db));
        length = 0;
    }
    sqlite3_close(db);
    if (length) { writes++; image_bytes = (unsigned)length; }
    return (size_t)length;
}

bool db_decode(const DbSchema *s, uint8_t *rows, uint8_t *image, size_t length)
{
    if (!db_valid(s) || length < 512 || length > DB_LIMIT ||
        memcmp(image, "SQLite format 3", 16)) return false;
    sqlite3 *db = open_image(image, length);
    if (!db) return false;
    bool ok = read_rows(db, s, rows);
    sqlite3_close(db);
    if (ok) image_bytes = length;
    return ok;
}

void db_report(void)
{
    unsigned floor = 0, stack = 0;
#ifdef ESP_PLATFORM
    floor = esp_get_minimum_free_heap_size();
    stack = uxTaskGetStackHighWaterMark(NULL);
#endif
    // Do not initialize SQLite when a non-database application asks for status.
    printf("SQLITE opens=%u writes=%u used=%u peak=%u image=%u floor=%u stack=%u\n",
           opens, writes, opens ? (unsigned)sqlite3_memory_used() : 0,
           opens ? (unsigned)sqlite3_memory_highwater(0) : 0, image_bytes, floor, stack);
}
