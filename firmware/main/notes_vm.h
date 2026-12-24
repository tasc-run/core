// SPDX-License-Identifier: MPL-2.0
#pragma once
#include "package.h"

typedef struct {
    bool (*read)(char *);
    bool (*write)(const char *);
    uint8_t (*policy)(const char *id, const uint8_t *pin);
    bool (*persist)(const char *id, const uint8_t *pin, uint8_t grants);
} NotesStorage;

// One active bundled Notes module, owned by the firmware UART task.
bool notes_start(const NotesStorage *storage);
bool notes_load(char *text);
bool notes_save(const char *text);
bool notes_app(const char *name, const char *current);
bool notes_can_write(void);
bool notes_set_access(bool writable);
