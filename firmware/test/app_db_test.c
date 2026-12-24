// SPDX-License-Identifier: MPL-2.0
#include "app_db.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

int main(void)
{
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
}
