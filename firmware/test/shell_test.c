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
static char stored[NOTE_BYTES + 1];
static unsigned writes;
static bool fail_save, fail_load, corrupt_readback;

static bool load_note(char *text)
{
    if (fail_load) return false;
    strcpy(text, corrupt_readback ? "Different" : stored);
    return true;
}

static bool init_storage(char *text) { return storage_ready && load_note(text); }

static bool save_note(const char *text)
{
    ++writes;
    if (fail_save) return false;
    assert(strlen(text) <= NOTE_BYTES);
    strcpy(stored, text);
    return true;
}

static const Platform platform = {
    "esp32s3", "0.1.0-dev", free_heap, init_storage, record, load_note, save_note,
    NULL, NULL, NULL, NULL, NULL
};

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

static bool read_only(void) { return false; }

static bool app_report(const char *name, const char *current)
{
    assert(!*name && !strcmp(current, stored));
    record("WASM report");
    return true;
}

static void previews(void)
{
    unsigned before = writes;
    CoreState committed = shell.core;
    uint8_t draft[sizeof shell.draft];
    memcpy(draft, shell.draft, sizeof draft);
    frame();
    char saved[sizeof output];
    strcpy(saved, output);
    assert(shell.text_size == 15);
    send("ui 12 0 2 c3a80a41\n");
    assert(!strcmp(output, "UI OK\n"));
    frame();
    assert(strcmp(output, saved));
    char preview[sizeof output];
    strcpy(preview, output);
    // The local monitor requests app metadata between each edit and frame.
    Platform monitor = platform;
    monitor.app = app_report;
    shell.platform = &monitor;
    send("app\n");
    assert(!strcmp(output, "WASM report\n"));
    frame();
    assert(!strcmp(output, preview));
    shell.platform = &platform;
    const char *invalid[] = {
        "ui 0 0 -\n", "ui 13 0 0 -\n", "ui 015 0 0 -\n", "ui 16 0 0 -\n",
        "ui\n", "ui 15 0 0 \n", "ui 15 -1 0 61\n", "ui 15 1 0 61\n", "ui 15 0 2 61\n",
        "ui 15 1 2 c3a8\n", "ui 15 0 1 c3a8\n", "ui 15 0 0 c0af\n", "ui 15 0 0 00\n",
        "ui 15 0 0 61ff\n", "ui 15 0 0 7f\n", "ui 15 1 1 -\n", "ui 15 0 0 6\n",
        "ui 15 0 0 6g\n", "ui 15 0 0 61\treboot\n", "ui 15 2560 0 61\n",
    };
    for (size_t i = 0; i < sizeof invalid / sizeof invalid[0]; ++i) {
        send(invalid[i]);
        assert(!strcmp(output, "UI ERROR\n"));
    }
    frame();
    assert(!strcmp(output, preview));
    assert(shell.text_size == 12);
    send("ui 14 0 0 -\n");
    assert(!strcmp(output, "UI OK\n") && shell.text_size == 14);
    char full[14 + 2 * (NOTE_BYTES + 1) + 2] = "ui 17 512 512 ";
    for (int i = 0; i <= NOTE_BYTES; ++i) memcpy(full + 14 + 2*i, "61", 2);
    strcpy(full + 14 + 2*(NOTE_BYTES + 1), "\n");
    send(full);
    assert(!strcmp(output, "UI ERROR\n"));
    strcpy(full + 14 + 2*NOTE_BYTES, "\n");
    send(full);
    assert(!strcmp(output, "UI OK\n"));
    assert(shell.text_size == 17);
    Platform restricted = platform;
    restricted.can_write = read_only;
    shell.platform = &restricted;
    send("ui 15 0 0 -\n");
    assert(!strcmp(output, "UI ERROR\n"));
    assert(shell.text_size == 17);
    send("ui 15 0 0 43616666c3a821\n");
    assert(!strcmp(output, "UI OK\n"));
    assert(shell.text_size == 15);
    shell.platform = &platform;
    assert(!memcmp(&shell.core, &committed, sizeof committed));
    assert(!memcmp(draft, shell.draft, sizeof draft));
    assert(writes == before && !strcmp(stored, committed.note));
    send("write Caffè!\n");
    assert(!strcmp(output, "Saved.\nNotes\nNOTE 43616666c3a821\n") && writes == before);
    frame();
    assert(!strcmp(saved, output));
    send("back\nui 15 0 0 -\n");
    assert(shell.core.page == HOME && strstr(output, "UI ERROR\n"));
    send("notes\n");
    frame();
    assert(!strcmp(saved, output));
}

static void notes(void)
{
    send("home\nup\nopen\n");
    assert(shell.core.page == NOTES && strstr(output, "> Notes\nNotes\nNOTE \n"));
    frame();
    char empty[sizeof output];
    strcpy(empty, output);
    send("write Caffè!\n");
    assert(!strcmp(output, "Saved.\nNotes\nNOTE 43616666c3a821\n"));
    assert(!strcmp(stored, "Caffè!") && writes == 1);
    previews();
    send("write Caffè!\n");
    assert(writes == 1);
    send("write Caffè\bE\n");
    assert(!strcmp(stored, "CaffE"));
    send("note set 43616666c3a80a7265626f6f740af09f8c8d\n");
    assert(!strcmp(stored, "Caffè\nreboot\n🌍"));
    frame();
    char saved[sizeof output];
    strcpy(saved, output);
    assert(strcmp(empty, saved));
    send("ui 12 0 0 -\n");
    assert(shell.text_size == 12);
    reset_output();
    shell_boot(&shell, &platform);
    assert(shell.text_size == 15);
    assert(!strstr(output, "NOTE ") && !strstr(output, "Caff"));
    send("notes\n");
    assert(!strcmp(output, "Notes\nNOTE 43616666c3a80a7265626f6f740af09f8c8d\n"));
    frame();
    assert(!strcmp(saved, output));

    const char *invalid[] = {
        "note set \n", "note set 4\n", "note set gg\n", "note set 410042\n",
        "note set 0d\n", "note set 7f\n", "note set c29f\n", "note set c0af\n",
        "note set e08080\n", "note set eda080\n", "note set f0808080\n",
        "note set f4908080\n", "note set e282\n", "write \xff\n", "write \t\n",
    };
    unsigned before = writes;
    for (size_t i = 0; i < sizeof invalid / sizeof invalid[0]; ++i) {
        send(invalid[i]);
        assert(!strcmp(output, "NOTE ERROR\n") && writes == before);
    }
    fail_save = true;
    send("note clear\n");
    assert(!strcmp(output, "NOTE ERROR\n") && !strcmp(stored, "Caffè\nreboot\n🌍"));
    fail_save = false;
    send("notes\n");
    assert(!strcmp(output, "Notes\nNOTE ERROR\n"));
    reset_output();
    shell_boot(&shell, &platform);
    assert(!strcmp(shell.core.note, stored));
    char command[9 + 2 * (NOTE_BYTES + 1) + 2] = "note set ";
    for (int i = 0; i <= NOTE_BYTES; ++i) memcpy(command + 9 + 2*i, "61", 2);
    strcpy(command + 9 + 2*(NOTE_BYTES + 1), "\n");
    send(command);
    assert(!strcmp(output, "NOTE ERROR\n") && writes == before + 1);
    strcpy(command + 9 + 2*NOTE_BYTES, "\n");
    send(command);
    assert(!strncmp(output, "Saved.\nNotes\nNOTE ", 18));
    assert(strlen(stored) == NOTE_BYTES && !strcmp(output + 18, command + 9));
    frame();
    send("note clear\n");
    assert(!strcmp(output, "Saved.\nNotes\nNOTE \n"));
    reset_output();
    shell_boot(&shell, &platform);
    send("notes\n");
    assert(!strcmp(output, "Notes\nNOTE \n"));
    frame();
    assert(!strcmp(empty, output));

    fail_load = true;
    send("write Verify\n");
    assert(!strcmp(output, "NOTE ERROR\n"));
    reset_output();
    shell_boot(&shell, &platform);
    assert(strstr(output, "System degraded."));
    send("note clear\n");
    assert(!strcmp(output, "NOTE ERROR\n") && !strcmp(stored, "Verify"));
    fail_load = false;
    reset_output();
    shell_boot(&shell, &platform);
    corrupt_readback = true;
    send("write New\n");
    assert(!strcmp(output, "NOTE ERROR\n") && !shell.core.storage);
    assert(!strcmp(shell.core.note, "Verify"));
    send("write blocked\n");
    assert(!strcmp(output, "NOTE ERROR\n") && !strcmp(stored, "New"));
    corrupt_readback = false;
    strcpy(stored, "Verify");
}

int main(void)
{
    assert(tasc_identity() == EXPECTED_ID);
    printf("Testing Core %s\n", tasc_identity() == CORE_RUST ? "Rust" : "TinyGo (host Go)");
    storage_ready = true;
    shell_boot(&shell, &platform);
    assert(strcmp(output, "tasc.\nTasc firmware 0.1.0-dev\nTarget: esp32s3\n"
                          "Heap free: 98765 bytes\nStorage: ready\nHome\n"
                          "> Status\n  About\n  Notes\nSystem ready.\n") == 0);

    frame();
    char home[sizeof output];
    strcpy(home, output);
    unsigned before = writes;
    send("ui 12\n");
    assert(!strcmp(output, "UI OK\n") && shell.text_size == 12);
    frame();
    assert(strcmp(home, output));
    send("ui 13\nui 012\nui 1x\nui 14 \n");
    assert(!strcmp(output, "UI ERROR\nUI ERROR\nUI ERROR\nUI ERROR\n") && shell.text_size == 12);
    send("down\nopen\nui 14\n");
    assert(shell.core.page == ABOUT && shell.core.selection == 1 && shell.text_size == 14);
    send("back\nup\nopen\nui 17\n");
    assert(shell.core.page == STATUS && shell.text_size == 17);
    send("back\n");
    assert(shell.text_size == 17 && shell.core.page == HOME && writes == before);
    send("ui 15\n");
    frame();
    assert(!strcmp(home, output));
    send("down\r\n");
    assert(strcmp(output, "Home\n  Status\n> About\n  Notes\n") == 0);
    frame();
    assert(strcmp(home, output) != 0);
    send("open\r");
    assert(strcmp(output, "About\n0.1.0-dev\n") == 0);
    frame();
    send("back\nup\nopen\n");
    assert(shell.core.page == STATUS && strstr(output, "Heap free: 98765 bytes\n"));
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

    notes();
    reset_output();
    storage_ready = false;
    shell_boot(&shell, &platform);
    assert(strstr(output, "Storage: unavailable\n"));
    assert(strstr(output, "System degraded.\n"));
    assert(!strstr(output, "System ready."));
    send("status\n");
    assert(strstr(output, "Storage: unavailable\n"));
    frame();
    send("notes\n");
    assert(!strcmp(output, "Notes\nNOTE ERROR\n"));
    frame();
    send("ui 15 0 0 -\n");
    assert(!strcmp(output, "UI ERROR\n"));
    send("write blocked\n");
    assert(!strcmp(output, "NOTE ERROR\n") && !strcmp(stored, "Verify"));
    puts("PASS firmware shell: navigation, frames, reboot, Notes UTF-8, size limit, NVS failures");
}
