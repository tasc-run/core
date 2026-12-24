// SPDX-License-Identifier: MPL-2.0
#pragma once

#include <stdbool.h>
#include "core.h"

typedef struct {
    const char *target;
    const char *version;
    uint32_t (*free_heap)(void);
    bool (*init_storage)(char *restored);
    void (*line)(const char *text);
    bool (*load_note)(char *text);
    bool (*save_note)(const char *text);
    bool (*app)(const char *name, const char *current);
    bool (*can_write)(void);
    bool (*set_access)(bool writable);
    bool (*manage)(char *args, const char *current, char *restored);
    bool (*available)(void);
} Platform;

typedef struct {
    const Platform *platform;
    CoreState core;
    uint8_t text_size;
    bool invalid;
    uint8_t draft[NOTE_BYTES + 1];
    char input[sizeof "ui 15 512 512 " + 2 * NOTE_BYTES];
    unsigned used;
} Shell;

void shell_boot(Shell *shell, const Platform *platform);
// Returns true only for a complete, valid reboot command.
bool shell_receive(Shell *shell, unsigned char byte);
