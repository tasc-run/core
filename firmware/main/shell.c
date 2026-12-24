// SPDX-License-Identifier: MPL-2.0
#include "shell.h"
#include "screen.h"

#include <stdio.h>
#include <string.h>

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
        break;
    case STATUS:
        p->line("Status");
        report(shell);
        break;
    case ABOUT:
        p->line("About");
        p->line(p->version);
        break;
    }
}

void shell_boot(Shell *shell, const Platform *platform)
{
    *shell = (Shell){.platform = platform};
    show(shell, SPLASH);
    char banner[64];
    snprintf(banner, sizeof banner, "Tasc firmware %s", platform->version);
    platform->line(banner);
    shell->storage = platform->init_storage();
    report(shell);
    show(shell, HOME);
    platform->line(shell->storage ? "System ready." : "System degraded.");
}

static bool execute(Shell *shell)
{
    const char *command = shell->input;
    void (*line)(const char *) = shell->platform->line;
    if (strcmp(command, "help") == 0) {
        line("Commands: help status home up down open back splash frame reboot");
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
        shell->selection = 1 - shell->selection;
        show(shell, HOME);
    } else if (shell->page == HOME && strcmp(command, "open") == 0) {
        show(shell, shell->selection == 0 ? STATUS : ABOUT);
    } else {
        line("Unknown command or invalid screen. Try help.");
    }
    return false;
}

bool shell_receive(Shell *shell, unsigned char byte)
{
    if (byte == '\r' || byte == '\n') {
        bool restart = false;
        if (shell->invalid) {
            shell->platform->line("Invalid input.");
        } else if (shell->used > 0) {
            shell->input[shell->used] = '\0';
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
            --shell->used;
        }
    } else if (byte < 32 || byte > 126 || shell->used == sizeof shell->input - 1) {
        // Discard the whole line, including any valid-looking suffix.
        shell->invalid = true;
    } else {
        shell->input[shell->used++] = (char)byte;
    }
    return false;
}
