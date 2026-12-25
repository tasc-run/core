// SPDX-License-Identifier: MPL-2.0
#include <stdio.h>
#include <string.h>
#include "sqlite3.h"

// Keep SQL formatting in memory without linking WASI file descriptors.
// Firmware queries use bounded identifier, integer and string fields.
#define snprintf(dst, n, ...) ((int)strlen(sqlite3_snprintf((int)(n), dst, __VA_ARGS__)))
#define printf(...) ((void)0)
#include "app_db.c"

DbSchema descriptor;
uint8_t rows[DB_IMAGE_PAGES * DB_VIEW];
uint8_t image[DB_LIMIT + DB_PADDING];

// SQLite's minimal CURRENT_* fallback still links libc time formatting.
// The firmware VFS has no clock and the codec uses no date expressions.
#include <time.h>
size_t strftime(char *out, size_t n, const char *format, const struct tm *value)
{
    (void)format;
    (void)value;
    if (n) *out = 0;
    return 0;
}
