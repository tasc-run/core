// SPDX-License-Identifier: MPL-2.0
#include "app_db.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

static void versioned(void)
{
    // One 4-row u8 table, then an i32+i64 table and a table added in v3.
    DbSchema legacy = {"SQL1", 1, 4, {0}, "old", {{"key", 1}}, {0}};
    DbSchema v2 = {0}, v3;
    const uint8_t bytes[] = "SQL2\2\2\0\0"
                            "\1\4\1old\0\1key\0"
                            "\2\2\2new\0\2score\0\3total";
    memcpy(&v2, bytes, sizeof bytes);
    v3 = v2;
    uint8_t *wire = (uint8_t *)&v3;
    wire[4] = wire[5] = 3;
    const uint8_t added[] = "\3\1\1extra\0\1value";
    memcpy(wire + sizeof bytes, added, sizeof added);
    assert(db_compatible(&legacy, &legacy) && db_compatible(&v2, &v2));
    assert(db_compatible(&legacy, &v2) && db_compatible(&v2, &v3) && db_compatible(&legacy, &v3));
    assert(!db_compatible(&v2, &legacy) && !db_compatible(&v3, &v2));
    DbSchema bad = v2;
    ((uint8_t *)&bad)[11] = 'a'; // Rename a saved table.
    assert(db_valid(&bad) && !db_compatible(&legacy, &bad) && !db_compatible(&v2, &bad));
    bad = v2;
    ((uint8_t *)&bad)[4] = ((uint8_t *)&bad)[20] = 1; // Add table in the wrong version.
    assert(db_valid(&bad) && !db_compatible(&legacy, &bad));
    bad = v3;
    ((uint8_t *)&bad)[20] = 3; // Skip version 2.
    assert(!db_valid(&bad));
    bad = v2;
    memcpy((uint8_t *)&bad + 23, "old", 3);
    assert(!db_valid(&bad));
    bad = v2;
    ((uint8_t *)&bad)[21] = 64;
    assert(!db_valid(&bad));
    bad = v2;
    ((uint8_t *)&bad)[163] = 1;
    assert(!db_valid(&bad));
    bad = v2;
    memset((uint8_t *)&bad + 11, 'x', sizeof bad - 11);
    assert(!db_valid(&bad));

    uint8_t data[DB_VIEW] = {3, 0, 7, 3}, readback[DB_VIEW];
    uint8_t image[DB_LIMIT + DB_PADDING] = {0};
    memset(data + 4, 0xff, 4); // -1
    data[15] = 0x80; // INT64_MIN
    data[16] = 5;
    data[27] = 0x40; // 2^62
    data[28] = 77;
    size_t size = db_encode(&v3, data, image);
    assert(size && image[63] == 3 && db_decode(&v3, readback, image, size));
    assert(!memcmp(data, readback, DB_VIEW));
    assert(!db_decode(&v2, readback, image, size));
    image[63] = 2;
    assert(!db_decode(&v3, readback, image, size));
    assert(db_query(&v3, data, 0, 0, 0, 3, 1) == 4);
    assert(db_query(&v3, data, 0, 0, 0, 3, 2) == 0);
    assert(db_query(&v3, data, 0, 255, 1, 0, 0) == 3);
    assert(db_query(&v3, data, 1, 0, 2, 0, 0) == 1);
    assert(db_query(&v3, data, 1, 1, 3, INT64_MIN, 0) == 1);
    assert(db_query(&v3, data, 1, 1, 4, INT64_C(1)<<61, 0) == 2);
    assert(db_query(&v3, data, 2, 0, 5, 77, 0) == 1);
    assert(db_query(&v3, data, 1, 1, 0, INT64_MAX, 0) == 0);
    assert(db_query(&v3, data, 0, 0, 6, 0, 0) == -1);
    assert(db_query(&v3, data, 0, 0, 0, 256, 0) == -1);
    assert(db_query(&v3, data, 1, 0, 0, INT64_MAX, 0) == -1);
    assert(db_query(&v3, data, 2, 1, 0, 0, 0) == -1);
    assert(db_query(&v3, data, 3, 0, 0, 0, 0) == -1);
    assert(db_query(&v3, data, 1, 0, 0, 0, -1) == -1);
    data[29] = 1;
    assert(!db_encode(&v3, data, image));
    assert(db_query(&v3, data, 0, 0, 0, 3, 0) == -1);
    db_report();
    puts("PASS SQL2 multi-table round trip, additive migrations and typed queries");
}

// Two dense tables can split into interior pages even though the packed
// app window still fits exactly in 512 bytes.
static void full_window(void)
{
    DbSchema schema = {0};
    uint8_t *p = (uint8_t *)&schema;
    memcpy(p, "SQL2", 4);
    p[4] = p[5] = 4;
    p += 8;
    for (unsigned i = 0; i < 4; ++i) {
        *p++ = i + 1;
        *p++ = i < 2 ? 63 : 1;
        *p++ = 4;
        *p++ = 'a' + i;
        *p++ = 0;
        for (unsigned j = 0; j < 4; ++j) {
            *p++ = 1;
            *p++ = 'a' + j;
            *p++ = 0;
        }
    }
    uint8_t rows[DB_VIEW], restored[DB_VIEW], image[DB_LIMIT + DB_PADDING] = {0};
    memset(rows, 255, sizeof rows);
    assert(db_valid(&schema));
    size_t size = db_encode(&schema, rows, image);
    assert(size > 8192 && size <= DB_BANK_BYTES);
    assert(db_decode(&schema, restored, image, size));
    assert(!memcmp(rows, restored, sizeof rows));
    assert(db_query(&schema, restored, 1, 3, 0, 255, 62) == 63);
    printf("PASS full SQL2 window, four tables, %zu bytes\n", size);
}

int main(void)
{
    full_window();
    DbSchema schema = {"SQL1", 3, 32, {0}, "measurements",
        {{"sensor", 1}, {"delta", 2}, {"epoch", 3}}, {0}};
    uint8_t rows[DB_VIEW] = {0}, readback[DB_VIEW];
    uint8_t image[DB_LIMIT+DB_PADDING] = {0};
    for (unsigned i = 0; i < 32*13; ++i) rows[i] = (uint8_t)(i*11+23);
    memset(rows+26, 0, 13);
    size_t size = db_encode(&schema, rows, image);
    db_report();
    assert(size > 0 && !memcmp(image, "SQLite format 3", 16));
    assert(db_decode(&schema, readback, image, size));
    assert(!memcmp(rows, readback, sizeof rows));
    assert(!db_decode(&schema, readback, image, DB_LIMIT+1));
    image[0] = 0;
    assert(!db_decode(&schema, readback, image, size));
    rows[511] = 1;
    assert(!db_encode(&schema, rows, image));
    schema.rows = 64;
    assert(!db_valid(&schema));
    schema.rows = 1;
    schema.columns[2].type = 0;
    assert(!db_valid(&schema));
    schema.columns[2].type = 2;
    strcpy(schema.columns[2].name, "delta");
    assert(!db_valid(&schema));
    strcpy(schema.columns[2].name, "position");
    assert(!db_valid(&schema));
    strcpy(schema.columns[2].name, "bad\"name");
    assert(!db_valid(&schema));
    strcpy(schema.columns[2].name, "epoch");
    strcpy(schema.table, "sqlite_schema");
    assert(!db_valid(&schema));
    db_report();
    puts("PASS SQLite image, signed and sparse rows, invalid schema and bounds");
    versioned();
}
