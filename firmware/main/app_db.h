// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>

enum { DB_BANK_BYTES = 16384, DB_LIMIT = 8192, DB_PADDING = 32, DB_VIEW = 512 };
typedef struct {
    char magic[4];
    uint8_t count, rows, reserved[2];
    char table[16];
    struct { char name[16]; uint8_t type; } columns[8];
    uint8_t tail[4];
} DbSchema;
_Static_assert(sizeof(DbSchema) == 164, "SQL1 SDK layout");

typedef struct {
    DbSchema schema;
    uint8_t digest[32];
    uint16_t length;
    uint8_t bank, reserved;
} DbRef;

bool db_valid(const DbSchema *schema);
// The caller owns a zero-padded DB_LIMIT + DB_PADDING buffer. SQLite never
// receives a filename from the app. A successful write returns its byte size.
size_t db_encode(const DbSchema *schema, const uint8_t *rows, uint8_t *image);
bool db_decode(const DbSchema *schema, uint8_t *rows, uint8_t *image, size_t length);
void db_report(void);
