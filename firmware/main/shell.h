// SPDX-License-Identifier: MPL-2.0
#pragma once

#include <stdbool.h>
#include <stdint.h>

typedef enum { SPLASH, HOME, STATUS, ABOUT } Page;

typedef struct {
    const char *target;
    const char *version;
    uint32_t (*free_heap)(void);
    bool (*init_storage)(void);
    void (*line)(const char *text);
} Platform;

typedef struct {
    const Platform *platform;
    Page page;
    unsigned selection;
    bool storage;
    bool invalid;
    char input[24];
    unsigned used;
} Shell;

void shell_boot(Shell *shell, const Platform *platform);
// Returns true only for a complete, valid reboot command.
bool shell_receive(Shell *shell, unsigned char byte);
