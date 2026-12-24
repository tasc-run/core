// SPDX-License-Identifier: MPL-2.0
#pragma once
#include "app_db.h"
#include "sqlite3.h"

sqlite3 *db_open_pager(DbFile *file);
