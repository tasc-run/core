// SPDX-License-Identifier: MPL-2.0
#include "shell.h"
#include "organizer.h"
#include "capabilities.h"
#include "peripherals.h"
#include "screen.h"
#ifdef ESP_PLATFORM
#include "cartridge.h"
#endif
#include "ui.h"

#include <stdio.h>
#include <string.h>

enum { DISPLAY_VERSION = 1 };

static void apply_power(Shell *shell);
static const Calendar *device_calendar;
int org_offset(unsigned utc) { return clock_offset(device_calendar, utc); }
int org_world(unsigned index, unsigned utc)
{
    static const int32_t points[][2] = {{41902800,12496400},{51507400,-127800},{35676200,139650300},
        {40712800,-74006000},{-33868800,151209300}};
    int offset = tasc_zone(points[index][0], points[index][1], utc);
    return offset == 1440 ? 0 : offset;
}

static void service_time(Shell *shell)
{
    if (!shell->platform->load_organizer) return;
    unsigned seconds = shell->platform->events->millis() / 1000;
    org_time(shell->calendar.now, seconds);
    shell->calendar.due = org_due();
    if (org_wake() && shell->core.page == SLEEP) {
        tasc_step(COMMAND, &shell->core, (const uint8_t *)"wake", 4, shell->draft);
        apply_power(shell);
        // Waking re-enables eligible sensors. Re-evaluate the UTC source and
        // offset before drawing any reminder or opening the notification list.
        org_time(shell->calendar.now, seconds);
        shell->calendar.due = org_due();
    }
}

static bool valid_size(unsigned size)
{
    return size == 12 || size == 14 || size == 15 || size == 17;
}

static void emit_note(Shell *shell)
{
    static const char digits[] = "0123456789abcdef";
    if (!shell->core.storage) {
        shell->platform->line("NOTE ERROR");
        return;
    }
    // The command has been consumed. Reuse its buffer for the UART reply.
    strcpy(shell->input, "NOTE ");
    char *end = shell->input + 5;
    for (const unsigned char *p = (const unsigned char *)shell->core.note; *p; ++p) {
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
    p->line(shell->core.storage ? "Storage: ready" : "Storage: unavailable");
    if (p->app && shell->core.storage) p->app("", shell->core.note);
}

// Only a matching GGA/RMC pair disciplines the clock. Keep it across the
// gap between sentences, never past loss of position or expiry of the date.
static bool receiver_clock(Shell *shell)
{
    const Receiver *r = peripherals_receiver();
    if (!r && !shell->receiver_clock) return false;
    Calendar *c = &shell->calendar;
    SystemClock *s = &c->clock;
    uint32_t previous = c->now;
    bool had_fix = s->fix, was_allowed = s->allowed;
    int offset = clock_offset(c, c->now);
    bool starting = !shell->receiver_clock;
    shell->receiver_clock = r != NULL;
    s->allowed = (device_enabled() & FEATURE_GNSS) != 0;
    s->fix = r && r->status == 2 && s->allowed;
    s->lat = s->fix ? r->lat : 0;
    s->lon = s->fix ? r->lon : 0;
    uint32_t utc = s->fix ? receiver_utc(r) : 0;
    if (utc) {
        if (starting || !s->gps_utc || shell->paired_tick != r->rmc_stamp) {
            shell->paired_tick = r->rmc_stamp;
            s->gps_utc = utc;
            s->gps_tick = r->rmc_stamp - (r->seconds % 60) * 1000;
            device_clock_synced();
        }
    } else if (starting || !s->fix || !r->minute ||
               r->seconds == r->rmc_seconds ||
               (shell->platform->events && shell->platform->events->millis() - shell->paired_tick >= GNSS_TTL)) {
        s->gps_utc = 0;
        if (!s->host) device_disable(FEATURE_CLOCK);
    }
    calendar_refresh(c);
    return previous != c->now || had_fix != s->fix || was_allowed != s->allowed ||
        offset != clock_offset(c, c->now);
}

static uint32_t finder_now(const Shell *shell)
{
    return shell->platform->events ? shell->platform->events->millis() : 0;
}

static void update_finder(Shell *shell)
{
    // A package launch may leave Settings outside the normal navigation path.
    if (shell->core.page != FINDER) finder_leave(&shell->finder);
    bool blocked = (shell->power & (POWER_SLEEPING | POWER_SAVING | POWER_SENSORS_BLOCKED)) != 0;
#ifdef ESP_PLATFORM
    // A cartridge session never owns the host. A physical port needs a
    // reviewed Bluetooth driver before device recovery can be enabled.
    blocked = blocked || cart_flags() != 0 || TASC_BOARD_REV != 0;
#endif
    if (finder_tick(&shell->finder, finder_now(shell), blocked) && shell->core.page == FINDER) {
        shell->core.selection = 0;
        screen_draw(shell);
    }
}

static void apply_power(Shell *shell)
{
    uint32_t flags = shell->power_prefs;
    if (shell->core.page == SLEEP) flags |= POWER_SLEEPING;
    // QEMU has no physical battery gauge. An unknown reading is never zero.
    shell->power = tasc_power(flags, UINT32_MAX);
    device_power(shell->power);
    update_finder(shell);
    peripherals_power(shell->power);
    receiver_clock(shell);
    bool allowed = (device_enabled() & FEATURE_GNSS) != 0;
    if (shell->calendar.clock.allowed != allowed) {
        shell->calendar.clock.allowed = allowed;
        calendar_refresh(&shell->calendar);
    }
}

static void show(Shell *shell)
{
    const Platform *p = shell->platform;
    if (shell->core.page == NOTES && p->available && !p->available()) {
        p->line("No app installed. Open App Manager.");
        shell->core.page = HOME;
    }
    const WidgetPage *widget = p->events && p->events->widgets ? p->events->widgets() : NULL;
    screen_draw(shell);
    switch (shell->core.page) {
    case SPLASH:
        p->line("tasc.");
        break;
    case HOME:
        p->line("Home");
        p->line(shell->core.selection == 0 ? "> Status" : "  Status");
        p->line(shell->core.selection == 1 ? "> About" : "  About");
        p->line(shell->core.selection == 2 ? "> Notes" : "  Notes");
        p->line(shell->core.selection == 3 ? "> Settings" : "  Settings");
        if (widget) {
            char item[20];
            snprintf(item, sizeof item, "%c %s", shell->core.selection == 4 ? '>' : ' ', widget->layout.title);
            p->line(item);
        } else p->line(shell->core.selection == 4 ? "> Timer" : "  Timer");
        p->line(shell->core.selection == 5 ? "> Organizer" : "  Organizer");
        break;
    case CALENDAR:
        p->line("Organizer");
        break;
    case CLOCK_PAGE:
        p->line("Date & time");
        break;
    case TIMER:
        p->line(widget ? "App" : "Timer");
        break;
    case SETTINGS:
        p->line("Settings");
        p->line(shell->core.selection == 0 ? "> Text size" : "  Text size");
        p->line(shell->core.selection == 1 ? "> Theme" : "  Theme");
        p->line(shell->core.selection == 2 ? "> Device" : "  Device");
        p->line(shell->core.selection == 3 ? "> Power" : "  Power");
        p->line(shell->core.selection == 4 ? "> Date & time" : "  Date & time");
        p->line(shell->core.selection == 5 ? "> Preferences" : "  Preferences");
        p->line(shell->core.selection == 6 ? "> Find my device" : "  Find my device");
        break;
    case FINDER:
        p->line("Find my device / Simulation");
        break;
    case DEVICE:
        p->line("Device");
        break;
    case POWER:
        p->line("Power");
        p->line(shell->core.selection == 0 ? "> Battery saver" : "  Battery saver");
        p->line(shell->core.selection == 1 ? "> Sensors" : "  Sensors");
        p->line(shell->core.selection == 2 ? "> Sleep now" : "  Sleep now");
        break;
    case SLEEP:
        p->line("Sleep");
        break;
    case STATUS:
        p->line("Status");
        report(shell);
        break;
    case ABOUT:
        p->line("About");
        p->line(p->version);
        p->line(BOARD_MODEL);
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
    peripherals_reset(platform->events ? platform->events->millis : NULL);
    bool ready = platform->init_storage(shell->input);
    const DisplayPrefs defaults = {DISPLAY_VERSION, 15, UI_SYSTEM};
    DisplayPrefs prefs = defaults;
    if (!platform->load_display(&prefs) || prefs.version != DISPLAY_VERSION ||
        !valid_size(prefs.text_size) || prefs.theme > UI_DARK) {
        prefs = defaults;
        shell->display_error = true;
    }
    shell->preferred_size = shell->text_size = prefs.text_size;
    shell->theme = prefs.theme;
    uint8_t power = 0;
    if (platform->load_power && (!platform->load_power(&power) || power > 3)) {
        shell->power_error = true;
        power = POWER_BLOCK_SENSORS;
    }
    device_calendar = &shell->calendar;
    if (platform->load_organizer) {
        memset(org_preferences(), 0, ORG_PREFS);
        memset(org_records(), 0, ORG_BYTES);
        shell->organizer_ready = org_reset(ready && platform->load_organizer());
        if (!shell->organizer_ready) platform->line("Organizer storage unavailable");
    } else calendar_load(&shell->calendar, ready ? platform->load_agenda : NULL);
    TimePrefs time = {.version = 1};
    SystemClock *clock = &shell->calendar.clock;
    clock->writable = ready && platform->load_clock && platform->load_clock(&time) &&
        time.version == 1 && time.manual <= 1 && time.offset >= -720 && time.offset <= 840 &&
        time.offset % 15 == 0 && time.delta >= -52596000 && time.delta <= 52596000;
    if (clock->writable) clock->saved = time;
    shell->power_prefs = power;
    apply_power(shell);
    show(shell);
    char banner[64];
    snprintf(banner, sizeof banner, "Tasc firmware %s", platform->version);
    platform->line(banner);
    tasc_step(BOOT, &shell->core, (const uint8_t *)shell->input,
              ready ? (uint32_t)strlen(shell->input) : UINT32_MAX, shell->draft);
    if (!shell->core.storage) device_disable(FEATURE_STORAGE);
    report(shell);
    show(shell);
    platform->line(shell->core.storage ? "System ready." : "System degraded.");
}

// Selection offsets refer to UTF-8 bytes, not host UTF-16 code units.
static bool offset(char **cursor, unsigned *value)
{
    char *p = *cursor;
    *value = 0;
    while (*p >= '0' && *p <= '9') {
        if (p - *cursor == 3) return false;
        *value = *value * 10 + (unsigned)(*p++ - '0');
    }
    if (p == *cursor || *p != ' ' || *value > NOTE_BYTES) return false;
    *cursor = p + 1;
    return true;
}

static bool preview(Shell *shell)
{
    const char *digits = shell->input + 3;
    if (digits[0] != '1' || digits[1] < '0' || digits[1] > '9') return false;
    unsigned size = 10 + (unsigned)(digits[1] - '0');
    if (!valid_size(size)) return false;
    if (!digits[2]) {
        shell->text_size = (uint8_t)size;
        screen_draw(shell);
        return true;
    }
    if (digits[2] != ' ' || shell->core.page != NOTES || !shell->core.storage) return false;
    char *hex = shell->input + 6;
    unsigned start, end;
    if (!offset(&hex, &start) || !offset(&hex, &end) || start > end) return false;

    // Reuse the selected Core's edit validation without entering the write
    // path. The temporary Core and draft are discarded after drawing.
    if (!strcmp(hex, "-")) {
        strcpy(shell->input, "note clear");
    } else {
        static const char prefix[] = "note set ";
        size_t length = strlen(hex);
        if (length > 2 * NOTE_BYTES) return false;
        memmove(shell->input + sizeof prefix - 1, hex, length + 1);
        memcpy(shell->input, prefix, sizeof prefix - 1);
    }
    CoreState state = shell->core;
    uint8_t draft[NOTE_BYTES + 1];
    uint32_t action = tasc_step(COMMAND, &state, (const uint8_t *)shell->input,
                                strlen(shell->input), draft);
    if (action != WRITE && action != SAVED) return false;
    if (action == WRITE && shell->platform->can_write && !shell->platform->can_write()) return false;
    if (end > strlen((const char *)draft) || (draft[start] & 0xc0) == 0x80 ||
        (draft[end] & 0xc0) == 0x80) return false;
    shell->text_size = (uint8_t)size;
    screen_edit(shell, (const char *)draft, start, end);
    return true;
}

static void adjust_display(Shell *shell, unsigned action)
{
    const Platform *p = shell->platform;
    if (action == TEXT_PREV || action == TEXT_NEXT) {
        shell->text_size = ui_adjust(action, shell->text_size);
        shell->preferred_size = shell->text_size;
    } else {
        shell->theme = ui_adjust(action, shell->theme);
    }
    // A monitor preview changes text_size but must not be saved with a theme.
    const DisplayPrefs prefs = {DISPLAY_VERSION, shell->preferred_size, shell->theme};
    DisplayPrefs stored = {0};
    shell->display_error = !p->save_display(&prefs) || !p->load_display(&stored) ||
                           memcmp(&stored, &prefs, sizeof prefs) != 0;
    show(shell);
}

static void refresh_clock(Shell *shell)
{
    service_time(shell);
    if (shell->core.page == CALENDAR && shell->platform->load_organizer &&
        (org_page() == ORG_APP || org_page() == ORG_INBOX)) org_action(0);
    // Keep an unsaved Notes preview intact when a reminder becomes due.
    if (shell->core.page == NOTES) ui_pending(shell->text_size, shell->calendar.due);
    else screen_draw(shell);
}

// Unsigned subtraction tolerates the millisecond counter wrapping. Preserve
// fractional seconds when a slow display or a background tab skips a frame.
void shell_poll(Shell *shell)
{
    update_finder(shell);
    peripherals_poll();
    bool changed = receiver_clock(shell);
    const EventDriver *e = shell->platform->events;
    if (e && (calendar_poll(&shell->calendar, e->millis()) || changed ||
        (shell->platform->load_organizer && shell->core.page == CALENDAR && org_page() == ORG_APP &&
         org_time(shell->calendar.now, e->millis()/1000)))) refresh_clock(shell);
    if (!e || shell->core.page != TIMER) return;
    uint32_t seconds = (e->millis() - shell->tick) / 1000;
    if (!seconds) return;
    shell->tick += seconds * 1000;
    uint32_t remaining, duration;
    bool running, writable;
    if (e->info(&remaining, &duration, &running, &writable) && running) {
        if (!e->action(5, seconds)) shell->event_error = true;
        screen_draw(shell);
    }
}

static bool execute(Shell *shell)
{
    const Platform *p = shell->platform;
    const EventDriver *e = p->events;
    Calendar *c = &shell->calendar;
    update_finder(shell);
    if (!strcmp(shell->input, "find-mesh")) {
        if (shell->core.page == FINDER) {
            finder_mesh(&shell->finder);
            screen_draw(shell);
        }
        return false;
    }
    if (!strncmp(shell->input, "find-route ", 11)) {
        char result[24];
        snprintf(result, sizeof result, "FIND %u", finder_route(&shell->finder, shell->input + 11));
        p->line(result);
        p->line("FIND END");
        return false;
    }
    if (!strcmp(shell->input, "link-guest")) {
        shell->finder.guest = true;
        update_finder(shell);
        return false;
    }
    if (!strncmp(shell->input, "link-", 5)) {
        const char *result = finder_peer(&shell->finder, finder_now(shell), shell->input + 5);
        p->line(result);
        if (shell->core.page == FINDER) {
            if (!strcmp(result, "LINK pending")) shell->core.selection = 0;
            screen_draw(shell);
        }
        return false;
    }
    if (shell->core.page == FINDER && (!strcmp(shell->input, "open") ||
        !strcmp(shell->input, "find-first") || !strcmp(shell->input, "find-second"))) {
        unsigned choice = !strcmp(shell->input, "open") ? shell->core.selection :
            !strcmp(shell->input, "find-second");
        if (finder_action(&shell->finder, finder_now(shell), choice))
            tasc_step(COMMAND, &shell->core, (const uint8_t *)"back", 4, shell->draft);
        else shell->core.selection = 0;
        show(shell);
        return false;
    }
    if (peripherals_command(shell->input, p->line)) {
        if (receiver_clock(shell)) refresh_clock(shell);
        return false;
    }
    if (!strncmp(shell->input, "sync ", 5)) {
        if (calendar_sync(c, shell->input + 5, e ? e->millis() : 0)) {
            device_clock_synced();
            refresh_clock(shell);
        } else p->line("Invalid UTC");
        return false;
    }
    if (!strncmp(shell->input, "fixutc ", 7)) {
        uint32_t time = shell->used == 23 ? tasc_minute((const uint8_t *)shell->input + 7) : 0;
        if (time && !peripherals_active() && !peripherals_exclusive() && c->clock.fix && c->clock.allowed) {
            c->clock.gps_utc = time;
            c->clock.gps_tick = e ? e->millis() : 0;
            device_clock_synced();
            calendar_refresh(c);
            refresh_clock(shell);
        } else p->line("Invalid GPS time");
        return false;
    }
    // Virtual samples must never replace a physical or companion fix.
    if (!strncmp(shell->input, "gps-", 4)) {
        if (peripherals_exclusive()) { p->line("GPS busy"); return false; }
        shell->receiver_clock = false;
        static const struct { const char *key; int32_t lat, lon; } fixes[] = {
            {"gps-rome", 41902800, 12496400}, {"gps-london", 51507400, -127800},
            {"gps-tokyo", 35676200, 139650300}, {"gps-unknown", 0, 0}, {"gps-off", 0, 0}
        };
        for (unsigned i = 0; i < sizeof fixes / sizeof fixes[0]; i++) {
            if (strcmp(shell->input, fixes[i].key)) continue;
            c->clock.gps_utc = 0;
            c->clock.lat = fixes[i].lat;
            c->clock.lon = fixes[i].lon;
            c->clock.fix = strcmp(shell->input, "gps-off") != 0;
            device_gnss(c->clock.fix);
            peripherals_sample(c->clock.fix, c->clock.lat, c->clock.lon);
            apply_power(shell);
            calendar_refresh(c);
            refresh_clock(shell);
            break;
        }
        return false;
    }
    if (!strcmp(shell->input, "runtime")) {
        if (p->load_organizer) {
            char info[112];
            const SystemClock *s = &c->clock;
            snprintf(info, sizeof info, "AGENDA %u %u %u %u %lu %d %u %u %u %u %u",
                org_count(), org_page(), org_mode(), org_due(), (unsigned long)c->now,
                clock_offset(c, c->now), s->saved.manual, s->field,
                shell->core.page == CLOCK_PAGE ? s->edit.manual : s->saved.manual,
                s->fix && s->allowed, !!s->error);
            p->line(info);
        } else calendar_report(c, shell->core.page == CLOCK_PAGE, p->line);
        char line[72];
        snprintf(line, sizeof line, "RUNTIME %u %u %lu %08lx %s", (unsigned)shell->core.page,
                 (unsigned)shell->core.selection, (unsigned long)shell->power,
                 (unsigned long)device_ready(), shell->power_error ? "ERROR" : "OK");
        p->line(line);
        snprintf(line, sizeof line, "FINDER %u %u %u", (unsigned)shell->finder.state, shell->finder.blocked, shell->finder.mesh);
        p->line(line);
        const WidgetPage *widget = e && e->widgets ? e->widgets() : NULL;
        if (widget) {
            snprintf(line, sizeof line, "LAUNCHER %s", widget->layout.title);
            p->line(line);
        }
        return false;
    }
    if (shell->core.page == SLEEP) {
        const char *line = shell->input;
        if (!strncmp(line, "pm ", 3)) {
            p->line("PM ERROR Wake the device first");
            memset(shell->input, 0, sizeof shell->input);
            p->line("PM END");
            return false;
        }
        if (strcmp(line, "frame") && strcmp(line, "wake") && strcmp(line, "back") &&
            strcmp(line, "open") && strcmp(line, "home") && strcmp(line, "reboot") &&
            strcmp(line, "features") && strncmp(line, "feature ", 8) &&
            strcmp(line, "app") && strcmp(line, "event-status") && strcmp(line, "prefs")) {
            p->line("Sleep");
            return false;
        }
    }
    if (p->load_organizer) {
        static const char *names[] = {"organizer", "calendar", "alarms", "tasks", "notifications", "preferences"};
        for (unsigned i = 0; i < sizeof names / sizeof names[0]; ++i) {
            if (strcmp(shell->input, names[i])) continue;
            tasc_step(COMMAND, &shell->core, (const uint8_t *)"calendar", 8, shell->draft);
            service_time(shell);
            org_open(i);
            show(shell);
            return false;
        }
        if (shell->core.page == CALENDAR) {
            static const char *actions[] = {"org-left", "open", "org-right", "up", "down", "back",
                                            "cal-type", "cal-bk", "right", "left"};
            for (unsigned i = 0; i < sizeof actions / sizeof actions[0]; ++i) {
                if (i == 6) {
                    if (strncmp(shell->input, "cal-type ", 9)) continue;
                    memset(org_text(), 0, 80);
                    memcpy(org_text(), shell->input+9, shell->used-9);
                } else if (strcmp(shell->input, actions[i])) continue;
                service_time(shell);
                if (org_action(i+2)) tasc_step(COMMAND, &shell->core, (const uint8_t *)"back", 4, shell->draft);
                c->due = org_due();
                show(shell);
                return false;
            }
        }
    } else if (shell->core.page == CALENDAR && !strncmp(shell->input, "cal-", 4)) {
        calendar_input(c, shell->input, p->load_agenda, p->save_agenda);
        show(shell);
        return false;
    }
    if (shell->core.page == CLOCK_PAGE && !strncmp(shell->input, "clk-", 4)) {
        clock_input(c, shell->input, p->save_clock);
        service_time(shell);
        if (!strcmp(shell->input, "clk-cancel") || (!strcmp(shell->input, "clk-save") && !c->clock.error))
            tasc_step(COMMAND, &shell->core, (const uint8_t *)"back", 4, shell->draft);
        show(shell);
        return false;
    }
    const bool timer = shell->core.page == TIMER;
    if (timer && strcmp(shell->input, "frame")) shell_poll(shell);
    if (!strcmp(shell->input, "event-status")) {
        if ((timer || (shell->core.page == CALENDAR && p->service_kind && p->service_kind())) && e) {
            e->report();
            if (shell->event_error) p->line("EVENT ERROR");
        } else p->line("NO EVENT");
        return false;
    }
    if (timer && e) {
        const char *line = shell->input;
        unsigned action = !strcmp(line, "open") ? 1 : !strcmp(line, "reset") ? 2 :
            (!strcmp(line, "up") || !strcmp(line, "left")) ? 3 :
            (!strcmp(line, "down") || !strcmp(line, "right")) ? 4 : 0;
        if (e->widgets && e->widgets() && (action || !strncmp(line, "key-", 4) ||
            !strcmp(line, "older") || !strcmp(line, "newer") || !strcmp(line, "recall") ||
            !strcmp(line, "erase-history") || !strcmp(line, "copy") || !strcmp(line, "paste") ||
            !strncmp(line, "paste-", 6))) {
            shell->event_error = !e->input || !e->input(line);
            show(shell);
            return false;
        }
        bool write = !strcmp(line, "event-write");
        if (action || write || !strcmp(line, "event-read")) {
            shell->event_error = !(action ? e->action(action, 0) : e->access(write));
            if (action == 1 || action == 2) shell->tick = e->millis();
            show(shell);
            return false;
        }
        if (!strcmp(line, "reboot") || !strcmp(line, "home") || !strcmp(line, "back") ||
            !strcmp(line, "splash") || !strcmp(line, "status") || !strcmp(line, "settings") ||
            !strcmp(line, "device") || !strcmp(line, "power") ||
            !strcmp(line, "notes") || !strncmp(line, "pm ", 3)) {
            uint32_t remaining, duration;
            bool running, writable;
            if (e->info(&remaining, &duration, &running, &writable) && running && !e->action(6, 0)) {
                shell->event_error = true;
                p->line("Timer state could not be saved.");
            }
        }
    }
    const bool list_features = !strcmp(shell->input, "features");
    if (list_features || !strncmp(shell->input, "feature ", 8)) {
        device_report(p->line, list_features ? NULL : shell->input + 8);
        return false;
    }
    if (!strcmp(shell->input, "prefs")) {
        static const char *const themes[] = {"system", "light", "dark"};
        char line[32];
        snprintf(line, sizeof line, "DISPLAY %u %s %s", (unsigned)shell->text_size,
                 themes[shell->theme], shell->display_error ? "ERROR" : "OK");
        p->line(line);
        return false;
    }
    if (p->manage && !strncmp(shell->input, "pm ", 3)) {
        char restored[NOTE_BYTES + 1] = {0};
        bool refresh = false;
        bool media = !strncmp(shell->input + 3, "cart ", 5);
        if (media && !shell->organizer_ready) p->line("PM ERROR Organizer storage unavailable");
        else if (shell->core.storage) refresh = p->manage(shell->input + 3, shell->core.note, restored);
        else p->line("PM ERROR Storage unavailable");
        if (media) memset(shell->input, 0, sizeof shell->input);
        p->line("PM END");
        if (refresh) {
            tasc_step(BOOT, &shell->core, (const uint8_t *)restored, strlen(restored), shell->draft);
            if (!shell->core.storage) device_disable(FEATURE_STORAGE);
            if (media) {
                memset(shell->draft, 0, sizeof shell->draft);
                memset(shell->input, 0, sizeof shell->input);
                service_time(shell);
            } else if (e && e->selected() && shell->core.storage) {
                if (p->service_kind && p->service_kind()) {
                    tasc_step(COMMAND, &shell->core, (const uint8_t *)"calendar", 8, shell->draft);
                    service_time(shell);
                    org_open(6);
                } else tasc_step(COMMAND, &shell->core, (const uint8_t *)"timer", 5, shell->draft);
                shell->tick = e->millis();
                shell->event_error = false;
            } else if (p->available() && shell->core.storage)
                tasc_step(COMMAND, &shell->core, (const uint8_t *)"notes", 5, shell->draft);
            show(shell);
        }
        return false;
    }
    if (p->set_access && !strncmp(shell->input, "access ", 7)) {
        const char *mode = shell->input + 7;
        bool write = !strcmp(mode, "write");
        if (!shell->core.storage || (!write && strcmp(mode, "read")) || !p->set_access(write))
            p->line("ACCESS ERROR");
        else
            show(shell);
        return false;
    }
    // Permission denial is not an NVS failure. Leave the Core's state intact,
    // even for an unchanged edit or an already empty note.
    if (p->can_write && shell->core.storage && !p->can_write() &&
        (!strncmp(shell->input, "write ", 6) || !strncmp(shell->input, "note ", 5))) {
        p->line("ACCESS DENIED");
        return false;
    }
    if (p->app && (!strcmp(shell->input, "app") || !strncmp(shell->input, "app ", 4))) {
        const char *name = shell->used == 3 ? "" : shell->input + 4;
        if (!shell->core.storage || shell->used == 4 || !p->app(name, shell->core.note)) {
            p->line("APP ERROR");
        } else if (*name) {
            show(shell);
        }
        return false;
    }
    uint8_t last_page = shell->core.page;
    uint32_t action = tasc_step(COMMAND, &shell->core, (const uint8_t *)shell->input,
                                shell->used, shell->draft);
    if (last_page == FINDER && shell->core.page != FINDER) finder_leave(&shell->finder);
    if (action == WRITE) {
        // The app must accept the edit before committing. The core checks
        // readback and decides whether storage can still be used.
        bool ok = p->save_note((const char *)shell->draft) && p->load_note(shell->input);
        action = tasc_step(WRITE_RESULT, &shell->core, (const uint8_t *)shell->input,
                           ok ? (uint32_t)strlen(shell->input) : UINT32_MAX, shell->draft);
        if (!shell->core.storage) device_disable(FEATURE_STORAGE);
    }
    switch (action) {
    case TEXT_PREV:
    case TEXT_NEXT:
    case THEME_PREV:
    case THEME_NEXT:
        adjust_display(shell, action);
        break;
    case SAVER_TOGGLE:
    case SENSORS_TOGGLE: {
        shell->power_prefs ^= action == SAVER_TOGGLE ? POWER_SAVER : POWER_BLOCK_SENSORS;
        uint8_t stored = UINT8_MAX;
        shell->power_error = !p->save_power || !p->load_power ||
            !p->save_power(shell->power_prefs) || !p->load_power(&stored) || stored != shell->power_prefs;
        apply_power(shell);
        show(shell);
        break;
    }
    case SAVED:
        p->line("Saved.");
        show(shell);
        break;
    case SHOW:
        apply_power(shell);
        service_time(shell);
        if (last_page != CALENDAR && shell->core.page == CALENDAR) {
            if (p->load_organizer) org_open(last_page == SETTINGS ? 5 : 0);
            else calendar_open(c);
        }
        if (last_page != CLOCK_PAGE && shell->core.page == CLOCK_PAGE) clock_open(c);
        if (shell->core.page == TIMER && e) {
            shell->tick = e->millis();
            shell->event_error = false;
            if (!e->open()) p->line("Install Timer in App Manager.");
            else if (p->service_kind && p->service_kind()) {
                tasc_step(COMMAND, &shell->core, (const uint8_t *)"calendar", 8, shell->draft);
                org_open(6);
            }
        }
        show(shell);
        break;
    case HELP:
        p->line("Device: device | features | feature <name> | runtime");
        p->line("Power: power | saver-toggle | sensors-toggle | sleep | wake");
        p->line("Timer: timer | up/down | open | reset | event-read | event-write | event-status");
        p->line("Commands: help status home up down open back splash frame reboot notes");
        p->line("Organizer: calendar | tasks | alarms | notifications | preferences | org-left | open | org-right | cal-type <text>");
        p->line("Clock: sync YYYY-MM-DD HH:MM (UTC) | clock | clk-source | clk-date | clk-time | clk-type <digits> | clk-save");
        p->line("Notes: write <text> | note set <UTF-8 hex> | note clear");
        p->line("Settings: settings | up/down | left/right/open | text-prev | text-next | theme-prev | theme-next");
        p->line("Display: prefs | ui <12|14|15|17> (temporary)");
        p->line("Notes preview: ui <12|14|15|17> <start byte> <end byte> <UTF-8 hex or ->");
        if (p->app) p->line("WebAssembly: app | app rust | app go");
        if (p->set_access) p->line("Current app: access read | access write");
        if (p->manage) p->line("Apps: app | pm launch <id> | pm remove <id> | pm cancel");
        break;
    case FRAME:
        screen_dump(p->line);
        break;
    case REBOOT:
        p->line("Rebooting.");
        return true;
    case ERROR_NOTE:
        if (!shell->core.storage) screen_draw(shell);
        p->line("NOTE ERROR");
        break;
    default:
        p->line("Unknown command or invalid screen. Try help.");
        break;
    }
    return false;
}

bool shell_receive(Shell *shell, unsigned char byte)
{
    if (byte == '\r' || byte == '\n') {
        bool restart = false;
        shell->input[shell->used] = '\0';
        bool note = strncmp(shell->input, "note ", 5) == 0 || strncmp(shell->input, "write ", 6) == 0;
        bool typing = (shell->used <= 88 && !strncmp(shell->input, "cal-type ", 9)) ||
                      (shell->used <= 68 && !strncmp(shell->input, "paste-", 6));
        bool manager = shell->platform->manage && !strncmp(shell->input, "pm ", 3);
        bool peripheral = shell->used <= 110 && (!strncmp(shell->input, "debug ", 6) ||
                          !strncmp(shell->input, "bridge ", 7));
        bool feature = shell->used <= 32 && !strncmp(shell->input, "feature ", 8);
        if (!strncmp(shell->input, "ui ", 3) || !strcmp(shell->input, "ui")) {
            bool ok = shell->core.page != SLEEP && !shell->invalid && shell->used > 3 && preview(shell);
            shell->platform->line(ok ? "UI OK" : "UI ERROR");
        } else if (manager && shell->invalid) {
            // An invalid command must invalidate the pending upload as well.
            if (shell->core.storage) shell->platform->manage("", NULL, NULL);
            else shell->platform->line("PM ERROR Storage unavailable");
            shell->platform->line("PM END");
        } else if (shell->invalid || (!note && !manager && !typing && !feature && !peripheral && shell->used >= 24)) {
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
    } else if (byte < 32 || (byte > 126 && (shell->used < 6 || memcmp(shell->input, "write ", 6)) &&
               (shell->used < 9 || memcmp(shell->input, "cal-type ", 9))) ||
               shell->used == sizeof shell->input - 1) {
        // Discard the whole line, including any valid-looking suffix.
        shell->invalid = true;
    } else {
        shell->input[shell->used++] = (char)byte;
    }
    return false;
}
