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
    // Only format 2 event records include this private, app-owned word.
    uint32_t state;
} AppRecord;
_Static_assert(offsetof(AppRecord, state) == 72 && sizeof(AppRecord) == 76, "app record layout");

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

// Event packages have their own VM, lifecycle and grant, independent of Notes.
bool event_selected(void);
bool event_open(void);
bool event_action(unsigned event, unsigned value);
bool event_info(uint32_t *remaining, uint32_t *duration, bool *running, bool *writable);
bool event_access(bool write);
void event_report(void);
