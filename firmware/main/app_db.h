// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>

enum { DB_BANK_BYTES = 16384, DB_LIMIT = DB_BANK_BYTES, DB_PADDING = 32, DB_VIEW = 512 };
enum { DB_BLOCK = 1024, DB_BLOCKS = 64, DB_FILE_BYTES = DB_BLOCK * DB_BLOCKS,
       DB_ZONE_BLOCKS = 96, DB_ZONE_BYTES = DB_ZONE_BLOCKS * DB_BLOCK };
// SQL1 uses these fixed fields. SQL2 packs versioned table definitions in
// the same 164 bytes, preserving the existing NVS reference format.
typedef struct {
    char magic[4];
    uint8_t count, rows, reserved[2];
    char table[16];
    struct { char name[16]; uint8_t type; } columns[8];
    uint8_t tail[4];
} DbSchema;
_Static_assert(sizeof(DbSchema) == 164, "SQL1 and SQL2 SDK layout");

typedef struct {
    DbSchema schema;
    uint8_t digest[32];
    // Banks 1/2 are legacy byte lengths. Zones 3/4 store a block count,
    // a one-past-last allocation cursor and a logical to physical block map.
    uint16_t length;
    uint8_t bank, cursor;
    uint8_t blocks[DB_BLOCKS];
} DbRef;
_Static_assert(offsetof(DbRef, blocks) == 200 && sizeof(DbRef) == 264, "database reference format");

bool db_valid(const DbSchema *schema);
bool db_compatible(const DbSchema *old, const DbSchema *next);
// Return position + 1, 0 for no match, or -1 for an invalid query or DB error.
int db_query(const DbSchema *schema, const uint8_t *rows, int table, int column,
             int op, int64_t value, int offset);
// All image users share a bounded SQLite connection and caller-owned buffer.
struct sqlite3;
struct sqlite3 *db_open_image(uint8_t *image, size_t length);
// Encode into DB_LIMIT + DB_PADDING bytes. Decode only needs length + DB_PADDING.
// Keep padding zero. A successful write returns the stored image size.
size_t db_encode(const DbSchema *schema, const uint8_t *rows, uint8_t *image);
bool db_decode(const DbSchema *schema, uint8_t *rows, uint8_t *image, size_t length);
// Portable images contain exactly db_pages(schema) contiguous SDK windows.
// The local flash pager has a separate, larger capacity.
enum { DB_IMAGE_PAGES = 4 };
size_t db_encode_pages(const DbSchema *schema, const uint8_t *rows, unsigned pages, uint8_t *image);
bool db_decode_pages(const DbSchema *schema, uint8_t *rows, unsigned pages, uint8_t *image, size_t length);
// A single short-lived, synchronous connection. Only the storage driver can
// choose a bank. SQLite accesses logical file offsets, never partition handles.
typedef struct {
    void *context;
    size_t length;
    bool (*read)(void *context, unsigned offset, void *bytes, unsigned size);
    bool (*write)(void *context, unsigned offset, const void *bytes, unsigned size);
} DbFile;

static inline unsigned db_pages(const DbSchema *s)
{
    return s && s->magic[3] == '3' ? s->reserved[0] : 1;
}

bool db_read_page(DbFile *file, const DbSchema *s, unsigned page, uint8_t *rows);
bool db_write_page(DbFile *file, const DbSchema *old, const DbSchema *s, unsigned page,
                   const uint8_t *rows, const uint8_t *seed);
// Successful database partition operations since boot, excluding NVS metadata.
extern unsigned db_programmed, db_erased, db_rotations;
void db_report(void);
