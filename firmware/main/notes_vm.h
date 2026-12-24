// SPDX-License-Identifier: MPL-2.0
#pragma once
#include "package.h"

typedef struct {
    bool (*read)(char *);
    bool (*write)(const char *);
    uint8_t (*policy)(const char *id, const uint8_t *pin);
    bool (*persist)(const char *id, const uint8_t *pin, uint8_t grants);
} NotesStorage;

// The UART task prepares an isolated candidate before committing a change.
typedef struct Vm Vm;
void vm_storage(const NotesStorage *drivers);
Vm *vm_prepare(const Package *package, uint8_t grants, const char *current, char *restored);
void vm_free(Vm *vm);
void vm_select(Vm *next);
void vm_grant(uint8_t policy);
void vm_report(const char *id);
bool notes_load(char *text);
bool notes_save(const char *text);
bool notes_app(const char *name, const char *current);
bool notes_can_write(void);
bool notes_set_access(bool writable);
