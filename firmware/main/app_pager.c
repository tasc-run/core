// SPDX-License-Identifier: MPL-2.0
// SQLite VFS for the shell task's single synchronous bank transaction.
// It cannot open paths, auxiliary files, journals, or any other app's bank.
#include "app_pager.h"
#include <string.h>

typedef struct {
    sqlite3_file base;
    DbFile *file;
} Pager;

static int close_file(sqlite3_file *f) { f->pMethods = NULL; return SQLITE_OK; }
static int read_file(sqlite3_file *f, void *dst, int n, sqlite3_int64 at)
{
    DbFile *file = ((Pager *)f)->file;
    if (at < 0 || n < 0) return SQLITE_IOERR_READ;
    unsigned take = at < (sqlite3_int64)file->length ? file->length - (size_t)at : 0;
    if (take > (unsigned)n) take = n;
    if (take && !file->read(file->context, (unsigned)at, dst, take)) return SQLITE_IOERR_READ;
    if (take == (unsigned)n) return SQLITE_OK;
    memset((uint8_t *)dst + take, 0, (unsigned)n - take);
    return SQLITE_IOERR_SHORT_READ;
}

static int write_file(sqlite3_file *f, const void *src, int n, sqlite3_int64 at)
{
    DbFile *file = ((Pager *)f)->file;
    if (!file->write) return SQLITE_READONLY;
    if (at < 0 || n <= 0 || at > DB_FILE_BYTES - n) return SQLITE_FULL;
    if (!file->write(file->context, (unsigned)at, src, (unsigned)n)) return SQLITE_IOERR_WRITE;
    if ((size_t)(at+n) > file->length) file->length = (size_t)(at+n);
    return SQLITE_OK;
}

static int truncate_file(sqlite3_file *f, sqlite3_int64 size)
{
    DbFile *file = ((Pager *)f)->file;
    if (!file->write || size < 0 || size > (sqlite3_int64)file->length) return SQLITE_IOERR_TRUNCATE;
    file->length = size;
    return SQLITE_OK;
}

static int file_size(sqlite3_file *f, sqlite3_int64 *size)
{
    *size = (sqlite3_int64)((Pager *)f)->file->length;
    return SQLITE_OK;
}

static int noop(sqlite3_file *f, int flags) { (void)f; (void)flags; return SQLITE_OK; }
static int reserved(sqlite3_file *f, int *out) { (void)f; *out = 0; return SQLITE_OK; }
static int control(sqlite3_file *f, int op, void *p) { (void)f; (void)op; (void)p; return SQLITE_NOTFOUND; }
static int sector(sqlite3_file *f) { (void)f; return 1024; }
static int features(sqlite3_file *f) { (void)f; return 0; }
static const sqlite3_io_methods methods = {
    .iVersion = 1, .xClose = close_file, .xRead = read_file, .xWrite = write_file,
    .xTruncate = truncate_file, .xSync = noop, .xFileSize = file_size,
    .xLock = noop, .xUnlock = noop, .xCheckReservedLock = reserved,
    .xFileControl = control, .xSectorSize = sector, .xDeviceCharacteristics = features
};

static int open_file(sqlite3_vfs *v, const char *path, sqlite3_file *f, int flags, int *out)
{
    f->pMethods = NULL;
    if (!v->pAppData || !(flags & SQLITE_OPEN_MAIN_DB) || !path || strcmp(path, "bank")) return SQLITE_CANTOPEN;
    ((Pager *)f)->file = v->pAppData;
    f->pMethods = &methods;
    if (out) *out = flags;
    return SQLITE_OK;
}
static int full_path(sqlite3_vfs *v, const char *name, int size, char *out)
{
    (void)v;
    if (strcmp(name, "bank") || size < 5) return SQLITE_CANTOPEN;
    memcpy(out, "bank", 5);
    return SQLITE_OK;
}
static int access_file(sqlite3_vfs *v, const char *name, int flags, int *out)
{
    (void)v; (void)name; (void)flags;
    *out = 0; // No auxiliary files exist.
    return SQLITE_OK;
}
static int delete_file(sqlite3_vfs *v, const char *name, int sync)
{
    (void)v; (void)name; (void)sync;
    return SQLITE_IOERR_DELETE;
}

sqlite3 *db_open_pager(DbFile *file)
{
    static sqlite3_vfs vfs = {.iVersion = 1, .szOsFile = sizeof(Pager), .mxPathname = 32,
        .zName = "app-bank", .xOpen = open_file, .xFullPathname = full_path,
        .xAccess = access_file, .xDelete = delete_file};
    if (!file || !file->read || file->length > DB_FILE_BYTES || vfs.pAppData) return NULL;
    sqlite3_hard_heap_limit64(65536);
    if (!sqlite3_vfs_find(vfs.zName)) {
        sqlite3_vfs *base = sqlite3_vfs_find(NULL);
        if (!base) return NULL;
        vfs.xRandomness = base->xRandomness;
        if (sqlite3_vfs_register(&vfs, 0) != SQLITE_OK) return NULL;
    }
    sqlite3 *db = NULL;
    vfs.pAppData = file;
    int flags = file->write ? SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE : SQLITE_OPEN_READONLY;
    int rc = sqlite3_open_v2("bank", &db, flags | SQLITE_OPEN_NOMUTEX, vfs.zName);
    vfs.pAppData = NULL;
    // The old bank remains immutable until NVS commit. No dirty spill before
    // COMMIT: each SQLite page is written to erased flash at most once.
    if (rc != SQLITE_OK || sqlite3_exec(db, "PRAGMA journal_mode=OFF;PRAGMA synchronous=OFF;"
        "PRAGMA page_size=1024;PRAGMA cache_size=3;PRAGMA cache_spill=OFF;PRAGMA max_page_count=64",
        NULL, NULL, NULL) != SQLITE_OK) {
        sqlite3_close(db);
        return NULL;
    }
    sqlite3_db_config(db, SQLITE_DBCONFIG_DEFENSIVE, 1, NULL);
    sqlite3_limit(db, SQLITE_LIMIT_LENGTH, 4096);
    sqlite3_limit(db, SQLITE_LIMIT_SQL_LENGTH, 1024);
    return db;
}
