// SPDX-License-Identifier: MPL-2.0
#pragma once
#include "notes_vm.h"

enum { APP_COUNT = 8, BANK_SIZE = 0x11000, APP_BYTES = PACKAGE_V1_HEADER + 65536 + PACKAGE_DIGEST };

// One atomic NVS record selects one of two banks per slot. Bank 0 is an
// explicit uninstall. Missing records alone can select a factory package.
typedef struct {
    uint8_t format, bank, grants;
    char id[33];
    uint8_t pin[PACKAGE_DIGEST];
    uint32_t length;
} AppRecord;
_Static_assert(sizeof(AppRecord) == 72, "app record layout");

typedef struct {
    bool (*read)(size_t offset, uint8_t *bytes, size_t size);
    bool (*get)(unsigned slot, AppRecord *record, bool *found);
    bool (*put)(unsigned slot, const AppRecord *record);
    bool (*erase)(size_t offset, size_t size);
    bool (*write)(size_t offset, const uint8_t *bytes, size_t size);
} AppStore;

const AppStore *app_store_init(void);
bool manager_start(const NotesStorage *storage, const AppStore *store, char *restored);
bool manager_command(char *args, const char *current, char *restored);
bool manager_available(void);
