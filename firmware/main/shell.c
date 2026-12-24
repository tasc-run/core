// SPDX-License-Identifier: MPL-2.0
#include "shell.h"
#include "screen.h"

#include <stdio.h>
#include <string.h>

uint32_t note_next(const char **cursor)
{
    const unsigned char *p = (const unsigned char *)*cursor;
    uint32_t c = *p++;
    if (c >= 0x80) {
        if (c < 0xc2 || c > 0xf4) return UINT32_MAX;
        unsigned count = c < 0xe0 ? 1 : c < 0xf0 ? 2 : 3;
        c &= 0x3fu >> count;
        for (unsigned i = 0; i < count; ++i) {
            if ((*p & 0xc0) != 0x80) return UINT32_MAX;
            c = (c << 6) | (*p++ & 0x3f);
        }
        if ((count == 2 && c < 0x800) || (count == 3 && c < 0x10000) ||
            (c >= 0xd800 && c <= 0xdfff) || c > 0x10ffff) return UINT32_MAX;
    }
    *cursor = (const char *)p;
    return c;
}

static bool valid_note(const char *text)
{
    while (*text) {
        uint32_t c = note_next(&text);
        if (c == UINT32_MAX || (c < 32 && c != '\n') || (c >= 127 && c <= 159)) return false;
    }
    return true;
}

static int digit(char c)
{
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static bool decode_note(const char *hex, char *text)
{
    size_t size = strlen(hex);
    if (!size || size % 2 || size > 2 * NOTE_BYTES) return false;
    for (size_t i = 0; i < size; i += 2) {
        int hi = digit(hex[i]), lo = digit(hex[i + 1]);
        if (hi < 0 || lo < 0 || (!hi && !lo)) return false;
        *text++ = (char)(hi * 16 + lo);
    }
    *text = '\0';
    return true;
}

static void emit_note(Shell *shell)
{
    static const char digits[] = "0123456789abcdef";
    if (!shell->storage) {
        shell->platform->line("NOTE ERROR");
        return;
    }
    // The command has been consumed. Reuse its buffer for the UART reply.
    strcpy(shell->input, "NOTE ");
    char *end = shell->input + 5;
    for (const unsigned char *p = (const unsigned char *)shell->note; *p; ++p) {
        *end++ = digits[*p >> 4];
        *end++ = digits[*p & 15];
    }
    *end = '\0';
    shell->platform->line(shell->input);
}

static void report(const Shell *shell)
{
    const Platform *p = shell->platform;
    char line[80];
    snprintf(line, sizeof line, "Target: %s", p->target);
    p->line(line);
    snprintf(line, sizeof line, "Heap free: %lu bytes", (unsigned long)p->free_heap());
    p->line(line);
    p->line(shell->storage ? "Storage: ready" : "Storage: unavailable");
}

static void show(Shell *shell, Page page)
{
    const Platform *p = shell->platform;
    shell->page = page;
    screen_draw(shell);
    switch (page) {
    case SPLASH:
        p->line("tasc.");
        break;
    case HOME:
        p->line("Home");
        p->line(shell->selection == 0 ? "> Status" : "  Status");
        p->line(shell->selection == 1 ? "> About" : "  About");
        p->line(shell->selection == 2 ? "> Notes" : "  Notes");
        break;
    case STATUS:
        p->line("Status");
        report(shell);
        break;
    case ABOUT:
        p->line("About");
        p->line(p->version);
        break;
    case NOTES:
        p->line("Notes");
        emit_note(shell);
        break;
    }
}

void shell_boot(Shell *shell, const Platform *platform)
{
    memset(shell, 0, sizeof *shell);
    shell->platform = platform;
    show(shell, SPLASH);
    char banner[64];
    snprintf(banner, sizeof banner, "Tasc firmware %s", platform->version);
    platform->line(banner);
    shell->storage = platform->init_storage() &&
                     platform->load_note(shell->note) && valid_note(shell->note);
    report(shell);
    show(shell, HOME);
    platform->line(shell->storage ? "System ready." : "System degraded.");
}

static bool edit_note(Shell *shell)
{
    if (!shell->storage) return false;
    char text[NOTE_BYTES + 1] = "";
    if (strncmp(shell->input, "note set ", 9) == 0) {
        if (!decode_note(shell->input + 9, text)) return false;
    } else if (strncmp(shell->input, "write ", 6) == 0) {
        const char *plain = shell->input + 6;
        if (!*plain || strlen(plain) > NOTE_BYTES) return false;
        strcpy(text, plain);
    } else if (strcmp(shell->input, "note clear") != 0) {
        return false;
    }
    if (!valid_note(text)) return false;
    if (strcmp(shell->note, text) != 0) {
        // A failed commit can leave an ambiguous state. Block further writes
        // until reboot rather than acknowledging the old cached value.
        if (!shell->platform->save_note(text) || !shell->platform->load_note(shell->note) ||
            strcmp(shell->note, text) != 0) {
            shell->storage = false;
            screen_draw(shell);
            return false;
        }
    }
    return true;
}

static bool execute(Shell *shell)
{
    const char *command = shell->input;
    void (*line)(const char *) = shell->platform->line;
    if (strcmp(command, "help") == 0) {
        line("Commands: help status home up down open back splash frame reboot notes");
        line("Notes: write <text> | note set <UTF-8 hex> | note clear");
    } else if (strcmp(command, "notes") == 0) {
        show(shell, NOTES);
    } else if (strncmp(command, "note ", 5) == 0 || strncmp(command, "write ", 6) == 0) {
        if (edit_note(shell)) {
            line("Saved.");
            show(shell, NOTES);
        } else {
            line("NOTE ERROR");
        }
    } else if (strcmp(command, "status") == 0) {
        show(shell, STATUS);
    } else if (strcmp(command, "home") == 0 || strcmp(command, "back") == 0) {
        show(shell, HOME);
    } else if (strcmp(command, "splash") == 0) {
        show(shell, SPLASH);
    } else if (strcmp(command, "frame") == 0) {
        screen_dump(line);
    } else if (strcmp(command, "reboot") == 0) {
        line("Rebooting.");
        return true;
    } else if (shell->page == HOME && (strcmp(command, "up") == 0 || strcmp(command, "down") == 0)) {
        shell->selection = (shell->selection + (strcmp(command, "up") == 0 ? 2 : 1)) % 3;
        show(shell, HOME);
    } else if (shell->page == HOME && strcmp(command, "open") == 0) {
        static const Page pages[] = {STATUS, ABOUT, NOTES};
        show(shell, pages[shell->selection]);
    } else {
        line("Unknown command or invalid screen. Try help.");
    }
    return false;
}

bool shell_receive(Shell *shell, unsigned char byte)
{
    if (byte == '\r' || byte == '\n') {
        bool restart = false;
        shell->input[shell->used] = '\0';
        bool note = strncmp(shell->input, "note ", 5) == 0 || strncmp(shell->input, "write ", 6) == 0;
        if (shell->invalid || (!note && shell->used >= 24)) {
            shell->platform->line(note ? "NOTE ERROR" : "Invalid input.");
        } else if (shell->used > 0) {
            restart = execute(shell);
        }
        shell->used = 0;
        shell->invalid = false;
        return restart;
    }
    if (shell->invalid) {
        return false;
    }
    if (byte == '\b' || byte == 127) {
        if (shell->used > 0) {
            while (--shell->used && ((unsigned char)shell->input[shell->used] & 0xc0) == 0x80) {}
        }
    } else if (byte < 32 || (byte > 126 && (shell->used < 6 || memcmp(shell->input, "write ", 6))) ||
               shell->used == sizeof shell->input - 1) {
        // Discard the whole line, including any valid-looking suffix.
        shell->invalid = true;
    } else {
        shell->input[shell->used++] = (char)byte;
    }
    return false;
}
