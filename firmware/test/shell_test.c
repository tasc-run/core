// SPDX-License-Identifier: MPL-2.0
#include "shell.h"
#include "capabilities.h"
#include "ui.h"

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

static uint8_t power_prefs;
static bool power_write_failed;
static bool load_power(uint8_t *value) { *value = power_prefs; return true; }
static bool save_power(uint8_t value)
{
    if (power_write_failed) return false;
    power_prefs = value;
    return true;
}

static DisplayPrefs display;
static unsigned display_writes;
static bool display_read_failed, display_write_failed, display_mismatch;

static bool load_display(DisplayPrefs *prefs)
{
    if (display_read_failed) return false;
    if (display.version) *prefs = display;
    if (display_mismatch) prefs->text_size = 12;
    return true;
}

static bool save_display(const DisplayPrefs *prefs)
{
    ++display_writes;
    if (display_write_failed) return false;
    display = *prefs;
    return true;
}

static const Platform platform = {
    "esp32s3", "0.1.0-dev", free_heap, init_storage, record, load_note, save_note,
    NULL, NULL, NULL, NULL, NULL, load_display, save_display, NULL, load_power, save_power,
    NULL, NULL, NULL, NULL, NULL, NULL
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
    send("home\nup\nup\nup\nup\nopen\n");
    assert(shell.core.page == NOTES && strstr(output, "> Notes\n  Settings\n  Timer\n  Organizer\nNotes\nNOTE \n"));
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
    device_configure(QEMU_READY, FEATURE_ALL);
    shell_boot(&shell, &platform);
    assert(!device_missing(FEATURE_STORAGE));
    corrupt_readback = true;
    send("write New\n");
    assert(!strcmp(output, "NOTE ERROR\n") && !shell.core.storage);
    assert(device_missing(FEATURE_STORAGE | FEATURE_DISPLAY) == FEATURE_STORAGE);
    send("feature storage\n");
    assert(!strcmp(output, "FEATURE storage unavailable\n"));
    assert(!strcmp(shell.core.note, "Verify"));
    send("write blocked\n");
    assert(!strcmp(output, "NOTE ERROR\n") && !strcmp(stored, "New"));
    corrupt_readback = false;
    strcpy(stored, "Verify");
}

static bool no_app(void) { return false; }

static bool remove_app(char *args, const char *current, char *restored)
{
    assert(!strcmp(args, "remove app") && !strcmp(current, "Verify"));
    restored[0] = 0;
    return true;
}

static uint32_t gps_tick;
static uint32_t receiver_ticks(void) { return gps_tick; }

static void finder_test(void)
{
    device_configure(QEMU_READY, FEATURE_ALL);
    power_prefs = 0;
    const EventDriver events = {.millis = receiver_ticks};
    Platform board = platform;
    board.events = &events;
    gps_tick = UINT32_MAX - 1000;
    reset_output();
    shell_boot(&shell, &board);
    send("settings\nup\nopen\nopen\n");
    assert(shell.core.page == FINDER && shell.finder.state == 1);
    gps_tick += 59999;
    send("right\nlink-request-2\n");
    assert(shell.finder.state == 34 && !shell.core.selection);
    gps_tick++;
    shell_poll(&shell);
    assert(!shell.finder.state);
    send("open\nlink-request-1\nback\n");
    assert(!shell.finder.state && shell.core.page == SETTINGS && shell.core.selection == 6);
    send("open\nopen\nlink-request-1\nopen\n");
    assert(!shell.finder.state);
    send("open\nlink-request-1\nfind-second\nlink-scan-2\nlink-scan-10\nlink-ring-1\n");
    assert(shell.finder.state == 19);
    assert(!finder_route(&shell.finder, "218100000"));
    send("find-mesh\n");
    assert(shell.finder.mesh && finder_route(&shell.finder, "218100000") == 1);
    assert(!finder_route(&shell.finder, "21810000x"));
    assert(!finder_route(&shell.finder, "2181000000"));
    assert(!finder_route(&shell.finder, "218109000"));
    send("link-scan-1\nlink-ring-1\n");
    assert(shell.finder.state == 211);
    gps_tick += 12000;
    shell_poll(&shell);
    assert(shell.finder.state == 147);
    gps_tick += 3000;
    send("link-ring-1\n");
    assert(shell.finder.state == 19);
    send("link-away-1\n");
    gps_tick += 29999;
    send("link-ring-2\n");
    assert(shell.finder.state == 20);
    gps_tick++;
    send("link-ring-2\n");
    assert(shell.finder.state == 85);
    send("back\npower\nsaver-toggle\n");
    assert(shell.finder.blocked && !shell.finder.mesh && shell.finder.state == 22);
    send("saver-toggle\nlink-scan-1\n");
    assert(!shell.finder.blocked && shell.finder.state == 22);
    send("back\nfinder\nopen\nback\npower\nsleep\n");
    assert(shell.finder.blocked && shell.finder.state == 22);
    send("wake\nfinder\nopen\nlink-guest\nlink-scan-1\n");
    assert(shell.finder.blocked && shell.finder.state == 22);
    gps_tick = 0;
    reset_output();
}

static void receiver_clock_test(void)
{
    device_configure(QEMU_READY, FEATURE_ALL);
    power_prefs = 0;
    const EventDriver events = {.millis = receiver_ticks};
    Platform board = platform;
    board.events = &events;
    reset_output();
    shell_boot(&shell, &board);
    send("debug on\n");
    send("debug nmea $GNGGA,123559.00,4154.1680,N,01229.7840,E,1,08,0.9,1,M,1,M,,*42\n");
    send("debug nmea $GNRMC,123559.00,A,4154.1680,N,01229.7840,E,0.0,0.0,261226,,,A*42\n");
    const uint32_t minute = tasc_minute((const uint8_t *)"2026-12-26 12:35");
    assert(shell.calendar.now == minute);
    gps_tick = 1500;
    shell_poll(&shell);
    assert(shell.calendar.now == minute + 1);
    send("debug status\n");
    assert(shell.calendar.now == minute + 1);
    gps_tick = 30000;
    shell_poll(&shell);
    assert(!shell.calendar.now && !shell.calendar.clock.fix && !shell.calendar.clock.gps_utc);
    send("debug off\n");
    reset_output();
}

static void device_power_test(void)
{
    device_configure(QEMU_READY | FEATURE_GNSS, FEATURE_ALL);
    power_prefs = 0;
    shell_boot(&shell, &platform);
    send("settings\ndown\ndown\nopen\n");
    assert(shell.core.page == DEVICE && shell.core.selection == 0);
    send("left\n");
    assert(shell.core.selection == 4);
    send("back\n");
    assert(shell.core.page == SETTINGS && shell.core.selection == 2);
    send("down\nopen\nopen\n");
    assert(shell.core.page == POWER && shell.power == (POWER_SAVER | POWER_SAVING | POWER_SENSORS_BLOCKED));
    assert(device_missing(FEATURE_GNSS) && (device_ready() & FEATURE_GNSS));
    shell_boot(&shell, &platform);
    assert(shell.power & POWER_SAVING);
    send("power\nsaver-toggle\nsensors-toggle\n");
    assert(shell.power == (POWER_BLOCK_SENSORS | POWER_SENSORS_BLOCKED));
    send("sensors-toggle\n");
    assert((device_enabled() & FEATURE_GNSS) && !shell.power);
    device_disable(FEATURE_STORAGE);
    send("sleep\n");
    assert(shell.core.page == SLEEP && (shell.power & POWER_SLEEPING) && device_missing(FEATURE_TIMER));
    send("status\nnote clear\nsettings\n");
    assert(shell.core.page == SLEEP && !strcmp(stored, "Verify"));
    send("wake\n");
    assert(shell.core.page == HOME && !shell.power && (device_enabled() & FEATURE_TIMER));
    assert(device_missing(FEATURE_STORAGE));
    power_write_failed = true;
    send("power\nopen\n");
    assert(shell.power_error && shell.power & POWER_SAVING);
    power_write_failed = false;
    power_prefs = 0xff;
    shell_boot(&shell, &platform);
    assert(shell.power_error && (shell.power & POWER_SENSORS_BLOCKED));
    power_prefs = 0;
    device_configure(QEMU_READY, FEATURE_ALL);
}

static void settings(void)
{
    unsigned before = writes;
    Platform device = platform;
    device.available = no_app;
    device.manage = remove_app;
    reset_output();
    shell_boot(&shell, &device);
    send("prefs\n");
    assert(!strcmp(output, "DISPLAY 15 system OK\n") && display_writes == 0);
    send("up\n");
    assert(strstr(output, "> Organizer\n"));
    send("up\n");
    assert(strstr(output, "> Timer\n"));
    send("up\nopen\n");
    assert(!strcmp(output, "Home\n  Status\n  About\n  Notes\n> Settings\n  Timer\n  Organizer\n"
                           "Settings\n> Text size\n  Theme\n  Device\n  Power\n  Date & time\n  Preferences\n  Find my device\n"));
    send("left\ndown\n");
    assert(strstr(output, "Settings\n  Text size\n> Theme\n"));
    send("left\n");
    assert(display_writes == 2 && display.text_size == 14 && display.theme == UI_DARK);
    send("back\n");
    assert(shell.core.page == HOME && shell.core.selection == 3);
    send("pm remove app\n");
    assert(shell.core.page == HOME && !shell.core.note[0]);
    send("prefs\n");
    assert(!strcmp(output, "DISPLAY 14 dark OK\n"));
    shell_boot(&shell, &device);
    assert(shell.text_size == 14 && shell.theme == UI_DARK && !shell.display_error);

    send("ui 12\nsettings\ntheme-next\nhome\n");
    assert(shell.core.selection == 3 && shell.text_size == 12 && shell.theme == UI_SYSTEM);
    assert(display_writes == 3 && display.text_size == 14);
    shell_boot(&shell, &device);
    assert(shell.text_size == 14 && shell.theme == UI_SYSTEM);
    send("settings\nopen\nright\ntext-next\n");
    assert(shell.text_size == 12);
    send("text-prev\ntheme-next\n");
    assert(shell.text_size == 17 && shell.theme == UI_LIGHT);

    display_write_failed = true;
    send("theme-next\n");
    send("prefs\n");
    assert(!strcmp(output, "DISPLAY 17 dark ERROR\n") && shell.core.storage);
    display_write_failed = false;
    shell_boot(&shell, &device);
    assert(shell.theme == UI_LIGHT && !shell.display_error);
    display_mismatch = true;
    send("settings\ntheme-prev\n");
    assert(shell.display_error && shell.core.storage);
    display_mismatch = false;
    send("theme-prev\n");
    assert(!shell.display_error && shell.theme == UI_DARK);
    assert(writes == before && !strcmp(stored, "Verify"));

    unsigned saved = display_writes;
    const DisplayPrefs invalid[] = {{2, 14, UI_LIGHT}, {1, 13, UI_LIGHT}, {1, 14, 3}};
    for (size_t i = 0; i < sizeof invalid / sizeof *invalid; ++i) {
        display = invalid[i];
        shell_boot(&shell, &device);
        send("prefs\n");
        assert(!strcmp(output, "DISPLAY 15 system ERROR\n") && shell.core.storage);
    }
    display = (DisplayPrefs){1, 17, UI_DARK};
    display_read_failed = true;
    shell_boot(&shell, &device);
    assert(shell.display_error && shell.text_size == 15 && shell.theme == UI_SYSTEM);
    assert(display_writes == saved);
    display_read_failed = false;
    storage_ready = false;
    device_configure(QEMU_READY, FEATURE_ALL);
    shell_boot(&shell, &device);
    assert(device_missing(FEATURE_STORAGE) == FEATURE_STORAGE);
    assert(!shell.core.storage && shell.theme == UI_DARK && shell.text_size == 17);
    send("settings\ntext-prev\n");
    assert(!shell.display_error && display.text_size == 15 && writes == before);
}

static uint8_t test_records[AGENDA_BYTES];
static bool agenda_mismatch;
static bool read_agenda(uint8_t *records)
{
    memcpy(records, test_records, AGENDA_BYTES);
    if (agenda_mismatch) records[30] = 77;
    return true;
}

static bool write_agenda(const uint8_t *records)
{
    memcpy(test_records, records, AGENDA_BYTES);
    return true;
}

static void calendar_test(void)
{
    Calendar c = {0};
    calendar_load(&c, read_agenda);
    assert(c.writable && !c.now);
    assert(!calendar_sync(&c, "2027-02-29 12:00", 0));
    assert(calendar_sync(&c, "2028-02-29 23:59", UINT32_MAX - 1000));
    uint32_t first = c.now;
    calendar_open(&c);
    const char *keys[] = {"cal-new", "cal-type Demo", "cal-ok", "cal-type 20280301",
                         "cal-ok", "cal-type 0000", "cal-ok", "cal-ok"};
    for (unsigned i = 0; i < sizeof keys / sizeof keys[0]; i++)
        calendar_input(&c, keys[i], read_agenda, write_agenda);
    assert(!c.mode && c.slot == 1 && !c.due);
    assert(!calendar_poll(&c, 58998));
    assert(calendar_poll(&c, 58999) && c.now == first + 1 && c.due == 1);
    agenda_mismatch = true;
    calendar_input(&c, "cal-ack", read_agenda, write_agenda);
    assert(!c.writable && c.due == 1 && c.error && !c.records[31]);
    Calendar reboot = {0};
    calendar_load(&reboot, read_agenda);
    assert(!reboot.writable && !reboot.records[0]);
    agenda_mismatch = false;
    calendar_load(&reboot, read_agenda);
    assert(reboot.writable && reboot.records[31] == 1);
    puts("PASS Calendar UTC rollover, tick wrap, readback failure and corrupt storage");
}

int main(void)
{
    assert(tasc_identity() == EXPECTED_ID);
    printf("Testing Core %s\n", tasc_identity() == CORE_RUST ? "Rust" : "TinyGo (host Go)");
    storage_ready = true;
    shell_boot(&shell, &platform);
    assert(strcmp(output, "tasc.\nTasc firmware 0.1.0-dev\nTarget: esp32s3\n"
                          "Heap free: 98765 bytes\nStorage: ready\nHome\n"
                          "> Status\n  About\n  Notes\n  Settings\n  Timer\n  Organizer\nSystem ready.\n") == 0);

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
    assert(strcmp(output, "Home\n  Status\n> About\n  Notes\n  Settings\n  Timer\n  Organizer\n") == 0);
    frame();
    assert(strcmp(home, output) != 0);
    send("open\r");
    assert(strcmp(output, "About\n0.1.0-dev\nLILYGO T-Deck Pro\n") == 0);
    device_configure(QEMU_READY | FEATURE_IMU, FEATURE_ALL & ~FEATURE_IMU);
    send("feature imu\n");
    assert(!strcmp(output, "FEATURE imu unavailable\n"));
    device_configure(QEMU_READY | FEATURE_IMU, FEATURE_ALL);
    send("feature imu\n");
    assert(!strcmp(output, "FEATURE imu enabled\n"));
    device_configure(QEMU_READY, FEATURE_ALL);
    send("feature storage.protected\n");
    assert(!strcmp(output, "FEATURE storage.protected unavailable\n"));
    device_configure(QEMU_READY | FEATURE_STORAGE_PROTECTED, FEATURE_ALL);
    send("feature storage.protected\n");
    assert(!strcmp(output, "FEATURE storage.protected enabled\n"));
    device_disable(FEATURE_STORAGE);
    assert(device_missing(FEATURE_STORAGE_PROTECTED) == FEATURE_STORAGE_PROTECTED);
    device_configure(QEMU_READY, FEATURE_ALL);
    send("features\n");
    assert(strstr(output, "DEVICE 1 lilygo-t-deck-pro "));
    assert(device_missing(FEATURE_DISPLAY | FEATURE_IMU) == FEATURE_IMU);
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

    calendar_test();
    notes();
    finder_test();
    receiver_clock_test();
    device_power_test();
    settings();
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
    puts("PASS firmware shell: navigation, frames, reboot, display settings, Notes UTF-8, size limit, NVS failures");
}
