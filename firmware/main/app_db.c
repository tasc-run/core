// SPDX-License-Identifier: MPL-2.0
#include "app_db.h"
#include "app_pager.h"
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

static bool valid_table(const DbSchema *s)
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

// Normalize SQL2 into the same validated table representation as SQL1.
// Each version appends tables. Existing rows therefore keep their offsets.
typedef struct {
    DbSchema tables[4];
    uint8_t since[4], count, version;
    unsigned bytes;
} Layout;

static bool read_name(const uint8_t **cursor, const uint8_t *end, char dest[16])
{
    const uint8_t *start = *cursor;
    const uint8_t *nul = memchr(start, 0, end - start);
    if (!nul || nul == start || nul - start > 15) return false;
    memcpy(dest, start, nul - start);
    *cursor = nul + 1;
    return true;
}

static unsigned table_bytes(const DbSchema *s)
{
    return stride(s) * s->rows;
}

static bool parse(const DbSchema *s, Layout *out)
{
    if (!s) return false;
    memset(out, 0, sizeof *out);
    if (!memcmp(s->magic, "SQL1", 4)) {
        if (!valid_table(s)) return false;
        out->tables[0] = *s;
        out->since[0] = out->count = out->version = 1;
        out->bytes = table_bytes(s);
        return true;
    }
    const uint8_t *wire = (const uint8_t *)s;
    const uint8_t *p = wire + 8, *end = wire + sizeof *s;
    bool paged = !memcmp(wire, "SQL3", 4);
    if ((!paged && memcmp(wire, "SQL2", 4)) || !wire[5] || wire[5] > 4 || wire[7] ||
        (paged ? wire[6] < 2 || wire[6] > 64 : wire[6] != 0)) return false;
    out->count = wire[5];
    unsigned version = 0;
    for (unsigned i = 0; i < out->count; i++) {
        if (end - p < 3) return false;
        unsigned since = *p++;
        if (!since || since < version || since > version + 1) return false;
        out->since[i] = version = since;
        DbSchema *t = &out->tables[i];
        memcpy(t->magic, "SQL1", 4);
        t->rows = *p++;
        t->count = *p++;
        if (t->count > 8 || !read_name(&p, end, t->table)) return false;
        for (unsigned j = 0; j < t->count; j++) {
            if (p == end) return false;
            t->columns[j].type = *p++;
            if (!read_name(&p, end, t->columns[j].name)) return false;
        }
        if (!valid_table(t)) return false;
        for (unsigned j = 0; j < i; j++)
            if (!strcmp(out->tables[j].table, t->table)) return false;
        out->bytes += table_bytes(t);
        if (out->bytes > DB_VIEW) return false;
    }
    out->version = version;
    return version == wire[4] && zero(p, end - p);
}

bool db_valid(const DbSchema *s)
{
    Layout layout;
    return parse(s, &layout);
}

bool db_compatible(const DbSchema *old, const DbSchema *next)
{
    Layout from, to;
    if (!parse(old, &from) || !parse(next, &to)) return false;
    if (!memcmp(old, next, sizeof *old)) return true;
    if (db_pages(old) > 1 && db_pages(old) != db_pages(next)) return false;
    if (db_pages(old) == 1 && db_pages(next) > 1 && !memcmp(&from, &to, sizeof from)) return true;
    if (to.version <= from.version || to.count <= from.count ||
        to.since[from.count] <= from.version) return false;
    return !memcmp(from.since, to.since, from.count) &&
           !memcmp(from.tables, to.tables, from.count * sizeof(DbSchema));
}

// Only these statements run, and all values are bound as integers.
// No SQL, handles or slot numbers cross the guest boundary.
static bool create_table(sqlite3 *db, const DbSchema *s)
{
    char sql[512];
    int n = snprintf(sql, sizeof sql, "CREATE TABLE \"%s\"(position INTEGER PRIMARY KEY", s->table);
    for (unsigned i = 0; i < s->count; i++)
        n += snprintf(sql+n, sizeof sql-n, ",\"%s\" INTEGER NOT NULL", s->columns[i].name);
    strcpy(sql+n, ") STRICT");
    return sqlite3_exec(db, sql, NULL, NULL, NULL) == SQLITE_OK;
}

static bool insert_rows(sqlite3 *db, const DbSchema *s, const uint8_t *rows, unsigned page,
                        const uint8_t *previous)
{
    char sql[128];
    int n = snprintf(sql, sizeof sql, "INSERT OR REPLACE INTO \"%s\" VALUES(?", s->table);
    for (unsigned i = 0; i < s->count; i++) { sql[n++] = ','; sql[n++] = '?'; }
    strcpy(sql+n, ")");
    sqlite3_stmt *stmt = NULL;
    if (sqlite3_prepare_v2(db, sql, -1, &stmt, NULL) != SQLITE_OK) return false;
    unsigned width = stride(s);
    bool ok = true;
    for (unsigned i = 0; ok && i < s->rows; ++i) {
        const uint8_t *row = rows + i * width;
        if (previous && !memcmp(previous + i*width, row, width)) continue;
        unsigned position = page * s->rows + i;
        if (zero(row, width)) {
            if (previous) {
                snprintf(sql, sizeof sql, "DELETE FROM \"%s\" WHERE position=%u", s->table, position);
                ok = sqlite3_exec(db, sql, NULL, NULL, NULL) == SQLITE_OK;
            }
            continue;
        }
        ok = sqlite3_bind_int(stmt, 1, position) == SQLITE_OK;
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
    return ok;
}

static bool read_rows(sqlite3 *db, const DbSchema *s, uint8_t *rows, int page, unsigned windows)
{
    char sql[128];
    if (page < 0) snprintf(sql, sizeof sql, "SELECT * FROM \"%s\" ORDER BY position", s->table);
    else snprintf(sql, sizeof sql, "SELECT * FROM \"%s\" WHERE position>=? AND position<? ORDER BY position", s->table);
    sqlite3_stmt *stmt = NULL;
    if (sqlite3_prepare_v2(db, sql, -1, &stmt, NULL) != SQLITE_OK) return false;
    bool ok = sqlite3_column_count(stmt) == 1 + s->count;
    for (int j = 0; ok && j <= s->count; j++) {
        const char *name = sqlite3_column_name(stmt, j);
        ok = name && !strcmp(name, j ? s->columns[j-1].name : "position");
    }
    int start = page < 0 ? 0 : page * s->rows;
    if (page >= 0) ok = ok && sqlite3_bind_int(stmt, 1, start) == SQLITE_OK &&
                       sqlite3_bind_int(stmt, 2, start + s->rows) == SQLITE_OK;
    int rc = SQLITE_ERROR, last = -1;
    unsigned width = stride(s);
    while (ok && (rc = sqlite3_step(stmt)) == SQLITE_ROW) {
        int64_t index = sqlite3_column_int64(stmt, 0);
        if (index < start) { ok = false; break; }
        index -= start;
        if (sqlite3_column_type(stmt, 0) != SQLITE_INTEGER || index <= last || index >= s->rows * windows) { ok = false; break; }
        last = (int)index;
        // Full images may contain holes. A table starts at the same offset
        // within each window, even when its rows occupy less than DB_VIEW.
        unsigned slot = (unsigned)index;
        uint8_t *row = rows + (slot / s->rows) * DB_VIEW + (slot % s->rows) * width;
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

static unsigned opens, writes, image_bytes, queries;
sqlite3 *db_open_image(uint8_t *image, size_t length)
{
    sqlite3 *db = NULL;
    // One short-lived connection at a time, plus the caller's fixed image.
    sqlite3_hard_heap_limit64(65536);
    if (sqlite3_open_v2(":memory:", &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE |
                        SQLITE_OPEN_MEMORY | SQLITE_OPEN_NOMUTEX, NULL) != SQLITE_OK ||
        (image && sqlite3_deserialize(db, "main", image, length, length ? length : DB_LIMIT,
                                     length ? SQLITE_DESERIALIZE_READONLY : 0) != SQLITE_OK)) {
        sqlite3_close(db);
        return NULL;
    }
    opens++;
    sqlite3_db_config(db, SQLITE_DBCONFIG_DEFENSIVE, 1, NULL);
    sqlite3_limit(db, SQLITE_LIMIT_LENGTH, 4096);
    sqlite3_limit(db, SQLITE_LIMIT_SQL_LENGTH, 1024);
    return db;
}

static bool write_all(sqlite3 *db, const Layout *layout, const uint8_t *rows, unsigned pages, bool versioned)
{
    if (sqlite3_exec(db, "BEGIN", NULL, NULL, NULL) != SQLITE_OK) return false;
    if (versioned) {
        char sql[32];
        snprintf(sql, sizeof sql, "PRAGMA user_version=%u", (unsigned)layout->version);
        if (sqlite3_exec(db, sql, NULL, NULL, NULL) != SQLITE_OK) return false;
    }
    for (unsigned i = 0; i < layout->count; i++) {
        const DbSchema *table = &layout->tables[i];
        if (!create_table(db, table)) return false;
        for (unsigned page = 0; page < pages; page++)
            if (!insert_rows(db, table, rows + page * DB_VIEW, page, NULL)) return false;
        rows += table_bytes(table);
    }
    return sqlite3_exec(db, "COMMIT", NULL, NULL, NULL) == SQLITE_OK;
}

size_t db_encode(const DbSchema *s, const uint8_t *rows, uint8_t *image)
{
    return db_encode_pages(s, rows, 1, image);
}

size_t db_encode_pages(const DbSchema *s, const uint8_t *rows, unsigned pages, uint8_t *image)
{
    Layout layout;
    if (!image || !rows || !parse(s, &layout) || pages != db_pages(s) || pages > DB_IMAGE_PAGES) return 0;
    for (unsigned page = 0; page < pages; page++)
        if (!zero(rows + page * DB_VIEW + layout.bytes, DB_VIEW - layout.bytes)) return 0;
    sqlite3 *db = db_open_image(image, 0);
    if (!db) return 0;
    sqlite3_int64 length = 0;
    if (!write_all(db, &layout, rows, pages, s->magic[3] != '1') ||
        sqlite3_serialize(db, "main", &length, SQLITE_SERIALIZE_NOCOPY) != image ||
        length <= 0 || length > DB_LIMIT) {
        printf("SQLite write error %d\n", sqlite3_errcode(db));
        length = 0;
    }
    sqlite3_close(db);
    if (length) { writes++; image_bytes = (unsigned)length; }
    return (size_t)length;
}

static bool matches(sqlite3 *db, const char *sql, int expected)
{
    sqlite3_stmt *stmt = NULL;
    if (sqlite3_prepare_v2(db, sql, -1, &stmt, NULL) != SQLITE_OK) return false;
    bool ok = sqlite3_step(stmt) == SQLITE_ROW && sqlite3_column_int(stmt, 0) == expected;
    sqlite3_finalize(stmt);
    return ok;
}

bool db_decode(const DbSchema *s, uint8_t *rows, uint8_t *image, size_t length)
{
    return db_decode_pages(s, rows, 1, image, length);
}

bool db_decode_pages(const DbSchema *s, uint8_t *rows, unsigned pages, uint8_t *image, size_t length)
{
    Layout layout;
    if (!rows || !image || !parse(s, &layout) || pages != db_pages(s) || pages > DB_IMAGE_PAGES ||
        length < 512 || length > DB_LIMIT ||
        memcmp(image, "SQLite format 3", 16)) return false;
    sqlite3 *db = db_open_image(image, length);
    if (!db) return false;
    memset(rows, 0, pages * DB_VIEW);
    bool ok = matches(db, "PRAGMA user_version", s->magic[3] == '1' ? 0 : layout.version) &&
              matches(db, "SELECT count(*) FROM sqlite_schema WHERE type='table'", layout.count);
    unsigned start = 0;
    for (unsigned i = 0; ok && i < layout.count; i++) {
        ok = read_rows(db, &layout.tables[i], rows + start, -1, pages);
        start += table_bytes(&layout.tables[i]);
    }
    sqlite3_close(db);
    if (ok) image_bytes = length;
    else memset(rows, 0, pages * DB_VIEW);
    return ok;
}

static unsigned page_reads, page_writes;
static bool check_file(sqlite3 *db, const DbSchema *s, const Layout *layout)
{
    return matches(db, "PRAGMA page_size", 1024) &&
           matches(db, "PRAGMA user_version", s->magic[3] == '1' ? 0 : layout->version) &&
           matches(db, "SELECT count(*) FROM sqlite_schema WHERE type='table'", layout->count);
}

bool db_read_page(DbFile *file, const DbSchema *s, unsigned page, uint8_t *rows)
{
    Layout layout;
    if (!rows || !file || file->write || !parse(s, &layout) || page >= db_pages(s)) return false;
    sqlite3 *db = db_open_pager(file);
    if (!db) return false;
    opens++;
    bool ok = check_file(db, s, &layout);
    memset(rows, 0, DB_VIEW);
    for (unsigned i = 0; ok && i < layout.count; i++) {
        const DbSchema *t = &layout.tables[i];
        ok = read_rows(db, t, rows, db_pages(s) == 1 ? -1 : (int)page, 1);
        rows += table_bytes(t);
    }
    sqlite3_close(db);
    if (ok) { page_reads++; image_bytes = file->length; }
    return ok;
}

// Replace one logical page across all tables. A migration can add tables
// without decoding or rewriting the rows of the earlier pages.
bool db_write_page(DbFile *file, const DbSchema *old, const DbSchema *s, unsigned page,
                   const uint8_t *rows, const uint8_t *seed)
{
    Layout before = {0}, layout;
    if (!file || !file->write || !rows || !parse(s, &layout) ||
        page >= db_pages(s) || !zero(rows + layout.bytes, DB_VIEW - layout.bytes) ||
        (old ? !file->length || !parse(old, &before) || !db_compatible(old, s) : file->length != 0) ||
        (!old && page && (!seed || !zero(seed + layout.bytes, DB_VIEW - layout.bytes)))) return false;
    sqlite3 *db = db_open_pager(file);
    if (!db) return false;
    opens++;
    bool ok = (!old || check_file(db, old, &before)) && sqlite3_exec(db, "BEGIN", NULL, NULL, NULL) == SQLITE_OK;
    char sql[128];
    if (ok && s->magic[3] != '1' && (!old || memcmp(old, s, sizeof *s))) {
        snprintf(sql, sizeof sql, "PRAGMA user_version=%u", (unsigned)layout.version);
        ok = sqlite3_exec(db, sql, NULL, NULL, NULL) == SQLITE_OK;
    }
    for (unsigned i = 0; ok && i < layout.count; i++) {
        const DbSchema *t = &layout.tables[i];
        uint8_t previous[DB_VIEW] = {0};
        if (i < before.count) {
            // Avoid rebalancing unchanged rows when only one entry changed.
            ok = read_rows(db, t, previous, (int)page, 1);
            if (ok && !memcmp(previous, rows, table_bytes(t))) {
                rows += table_bytes(t);
                continue;
            }
        } else {
            ok = create_table(db, t);
            if (ok && !old && page) {
                ok = insert_rows(db, t, seed, 0, NULL);
                seed += table_bytes(t);
            }
        }
        ok = ok && insert_rows(db, t, rows, page, i < before.count ? previous : NULL);
        rows += table_bytes(t);
    }
    ok = ok && sqlite3_exec(db, "COMMIT", NULL, NULL, NULL) == SQLITE_OK;
    if (!ok) printf("SQLite page write error %d\n", sqlite3_errcode(db));
    sqlite3_close(db);
    if (ok) { writes++; page_writes++; image_bytes = file->length; }
    return ok;
}

int db_query(const DbSchema *s, const uint8_t *rows, int table, int column, int op, int64_t value, int offset)
{
    static const char *const operators[] = {"=", "!=", "<", "<=", ">", ">="};
    Layout layout;
    if (!rows || !parse(s, &layout) || table < 0 || table >= layout.count ||
        op < 0 || op >= 6 || offset < 0 || !zero(rows + layout.bytes, DB_VIEW - layout.bytes)) return -1;
    const DbSchema *t = &layout.tables[table];
    if (column < 0 || (column >= t->count && column != 255)) return -1;
    unsigned width = column == 255 ? 4 : widths[t->columns[column].type];
    if ((width == 1 && (uint8_t)value != value) || (width == 4 && (int32_t)value != value)) return -1;
    for (int i = 0; i < table; i++) rows += table_bytes(&layout.tables[i]);

    // Query the live window, including unsaved edits. Materialize only the
    // requested table in a short-lived memory database with no flash writes.
    sqlite3 *db = db_open_image(NULL, 0);
    if (!db) return -1;
    const char *name = column == 255 ? "position" : t->columns[column].name;
    char sql[128];
    snprintf(sql, sizeof sql, "SELECT position FROM \"%s\" WHERE \"%s\" %s ? ORDER BY position LIMIT 1 OFFSET ?",
             t->table, name, operators[op]);
    sqlite3_stmt *stmt = NULL;
    int result = -1;
    if (sqlite3_exec(db, "BEGIN", NULL, NULL, NULL) == SQLITE_OK && create_table(db, t) && insert_rows(db, t, rows, 0, NULL) &&
        sqlite3_prepare_v2(db, sql, -1, &stmt, NULL) == SQLITE_OK &&
        sqlite3_bind_int64(stmt, 1, value) == SQLITE_OK && sqlite3_bind_int(stmt, 2, offset) == SQLITE_OK) {
        int rc = sqlite3_step(stmt);
        if (rc == SQLITE_ROW || rc == SQLITE_DONE) {
            queries++;
            result = rc == SQLITE_ROW ? sqlite3_column_int(stmt, 0) + 1 : 0;
        }
    }
    sqlite3_finalize(stmt);
    sqlite3_close(db);
    return result;
}

unsigned db_programmed, db_erased, db_rotations;

void db_report(void)
{
    unsigned floor = 0, stack = 0;
#ifdef ESP_PLATFORM
    floor = esp_get_minimum_free_heap_size();
    stack = uxTaskGetStackHighWaterMark(NULL);
#endif
    // Do not initialize SQLite when a non-database application asks for status.
    printf("SQLITE opens=%u writes=%u used=%u peak=%u image=%u floor=%u stack=%u queries=%u page_reads=%u page_writes=%u programmed=%u erased=%u rotations=%u\n",
           opens, writes, opens ? (unsigned)sqlite3_memory_used() : 0,
           opens ? (unsigned)sqlite3_memory_highwater(0) : 0, image_bytes, floor, stack, queries, page_reads, page_writes,
           db_programmed, db_erased, db_rotations);
}
