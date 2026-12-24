// SPDX-License-Identifier: MPL-2.0
#pragma once

#include <stdbool.h>
#include <stdint.h>

enum { NOTE_BYTES = 512 };
typedef enum { SPLASH, HOME, STATUS, ABOUT, NOTES } Page;

typedef struct {
    const char *target;
    const char *version;
    uint32_t (*free_heap)(void);
    bool (*init_storage)(void);
    void (*line)(const char *text);
    bool (*load_note)(char *text);
    bool (*save_note)(const char *text);
} Platform;

typedef struct {
    const Platform *platform;
    Page page;
    unsigned selection;
    bool storage;
    bool invalid;
    char note[NOTE_BYTES + 1];
    char input[sizeof "note set " + 2 * NOTE_BYTES];
    unsigned used;
} Shell;

// Advances by one UTF-8 scalar, or returns UINT32_MAX for malformed input.
uint32_t note_next(const char **cursor);
void shell_boot(Shell *shell, const Platform *platform);
// Returns true only for a complete, valid reboot command.
bool shell_receive(Shell *shell, unsigned char byte);
