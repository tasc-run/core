// SPDX-License-Identifier: MPL-2.0
#include "shell.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

static Shell shell;
static bool storage_ready;
static char output[21000];
static size_t used;

static void record(const char *text)
{
    size_t size = strlen(text);
    assert(used + size + 2 <= sizeof output);
    memcpy(output + used, text, size);
    used += size;
    output[used++] = '\n';
    output[used] = '\0';
}

static uint32_t free_heap(void) { return 98765; }
static bool init_storage(void) { return storage_ready; }
static const Platform platform = {"esp32s3", "0.1.0-dev", free_heap, init_storage, record};

static void reset_output(void)
{
    used = 0;
    output[0] = '\0';
}

static void send(const char *bytes)
{
    reset_output();
    for (; *bytes; ++bytes) {
        assert(!shell_receive(&shell, (unsigned char)*bytes));
    }
}

static void frame(void)
{
    send("frame\n");
    const char *start = "FRAME 240 320\n";
    assert(strncmp(output, start, strlen(start)) == 0);
    const char *row = output + strlen(start);
    for (int y = 0; y < 320; ++y) {
        assert(strspn(row, "0123456789abcdef") == 60);
        assert(row[60] == '\n');
        row += 61;
    }
    assert(strcmp(row, "END FRAME\n") == 0);
    assert(strpbrk(output + strlen(start), "123456789abcdef") != NULL);
}

int main(void)
{
    storage_ready = true;
    shell_boot(&shell, &platform);
    assert(strcmp(output, "tasc.\nTasc firmware 0.1.0-dev\nTarget: esp32s3\n"
                          "Heap free: 98765 bytes\nStorage: ready\nHome\n"
                          "> Status\n  About\nSystem ready.\n") == 0);

    frame();
    char home[sizeof output];
    strcpy(home, output);
    send("down\r\n");
    assert(strcmp(output, "Home\n  Status\n> About\n") == 0);
    frame();
    assert(strcmp(home, output) != 0);
    send("open\r");
    assert(strcmp(output, "About\n0.1.0-dev\n") == 0);
    frame();
    send("back\nup\nopen\n");
    assert(shell.page == STATUS && strstr(output, "Heap free: 98765 bytes\n"));
    frame();
    send("splash\n");
    assert(strcmp(output, "tasc.\n") == 0);
    frame();
    assert(strcmp(home, output) != 0);
    send("homf\be\n");
    frame();
    assert(strcmp(home, output) == 0);

    send("nonexistent\n");
    assert(strstr(output, "Unknown command"));
    send("123456789012345678901234reboot\n");
    assert(strcmp(output, "Invalid input.\n") == 0);
    send("reboot");
    assert(!shell_receive(&shell, 0));
    assert(!shell_receive(&shell, '\n'));
    assert(strcmp(output, "Invalid input.\n") == 0);
    send("help\n");
    assert(strstr(output, "Commands: help status home"));
    send("reboot");
    assert(shell_receive(&shell, '\r'));
    assert(strcmp(output, "Rebooting.\n") == 0);

    reset_output();
    storage_ready = false;
    shell_boot(&shell, &platform);
    assert(strstr(output, "Storage: unavailable\n"));
    assert(strstr(output, "System degraded.\n"));
    assert(!strstr(output, "System ready."));
    send("status\n");
    assert(strstr(output, "Storage: unavailable\n"));
    frame();
    puts("PASS firmware shell: boot, navigation, 1-bit frames, input, reboot, NVS failure");
}
