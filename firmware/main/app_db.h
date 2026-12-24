// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>

enum { DB_BANK_BYTES = 16384, DB_LIMIT = DB_BANK_BYTES, DB_PADDING = 32, DB_VIEW = 512 };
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
    uint16_t length;
    uint8_t bank, reserved;
} DbRef;

bool db_valid(const DbSchema *schema);
bool db_compatible(const DbSchema *old, const DbSchema *next);
// Return position + 1, 0 for no match, or -1 for an invalid query or DB error.
int db_query(const DbSchema *schema, const uint8_t *rows, int table, int column,
             int op, int64_t value, int offset);
// Encode into DB_LIMIT + DB_PADDING bytes. Decode only needs length + DB_PADDING.
// Keep padding zero. A successful write returns the stored image size.
size_t db_encode(const DbSchema *schema, const uint8_t *rows, uint8_t *image);
bool db_decode(const DbSchema *schema, uint8_t *rows, uint8_t *image, size_t length);
void db_report(void);
