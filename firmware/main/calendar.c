// SPDX-License-Identifier: MPL-2.0
#include "calendar.h"
#include "ui.h"

#include <stdio.h>
#include <string.h>

// The clock driver owns the UTC sample and preferences. Core validates dates,
// resolves zones and operates on the persistent UTC records.
static int zone(const SystemClock *clock, const TimePrefs *prefs, uint32_t utc)
{
    if (!prefs->manual && clock->fix && clock->allowed) {
        int offset = tasc_zone(clock->lat, clock->lon, utc);
        if (offset != 1440) return offset;
    }
    return prefs->offset;
}

int clock_offset(const Calendar *c, unsigned utc) { return zone(&c->clock, &c->clock.saved, utc); }

static uint32_t instant(const SystemClock *clock, const TimePrefs *prefs)
{
    if (!prefs->manual && clock->fix && clock->allowed && clock->gps_utc) return clock->gps_utc;
    if (!clock->host) return 0;
    return clock->host + (prefs->manual ? (uint32_t)prefs->delta : 0);
}

static void local_stamp(const SystemClock *clock, const TimePrefs *prefs, uint32_t utc, uint8_t *stamp)
{
    if (!utc || !tasc_stamp(utc + zone(clock, prefs, utc), stamp)) memset(stamp, 0, 16);
}

static uint8_t *row(Calendar *c, unsigned slot)
{
    return c->records + (slot - 1) * ENTRY_BYTES;
}

void calendar_refresh(Calendar *c)
{
    c->now = instant(&c->clock, &c->clock.saved);
    c->due = tasc_agenda(AGENDA_DUE, c->records, 0, NULL, c->now);
    if (c->due > AGENDA_SLOTS) c->due = 0;
}

void calendar_load(Calendar *c, AgendaLoad load)
{
    c->writable = load && load(c->records) && !tasc_agenda(AGENDA_CHECK, c->records, 0, NULL, 0);
    if (!c->writable) memset(c->records, 0, sizeof c->records);
}

bool calendar_sync(Calendar *c, const char *stamp, uint32_t tick)
{
    if (strlen(stamp) != 16) return false;
    uint32_t time = tasc_minute((const uint8_t *)stamp);
    if (!time) return false;
    c->clock.host = time;
    c->clock.tick = tick;
    calendar_refresh(c);
    return true;
}

bool calendar_poll(Calendar *c, uint32_t tick)
{
    SystemClock *s = &c->clock;
    uint32_t minutes = s->host ? (tick - s->tick) / 60000 : 0;
    uint32_t gps_minutes = s->gps_utc ? (tick - s->gps_tick) / 60000 : 0;
    if (!minutes && !gps_minutes) return false;
    s->tick += minutes * 60000;
    s->host += minutes;
    s->gps_tick += gps_minutes * 60000;
    s->gps_utc += gps_minutes;
    calendar_refresh(c);
    return true;
}

static bool digits(uint8_t *stamp, bool date, bool replace, const char *text)
{
    uint8_t value[8];
    unsigned n = 0, width = date ? 10 : 5, max = date ? 8 : 4;
    uint8_t *part = stamp + (date ? 0 : 11);
    if (!text || !replace) {
        for (unsigned i = 0; i < width && n < max; i++)
            if (part[i] >= '0' && part[i] <= '9') value[n++] = part[i];
    }
    if (!text && n) --n;
    for (; text && *text; text++) {
        if (*text == (date ? '-' : ':')) continue;
        if (*text < '0' || *text > '9' || n == max) return false;
        value[n++] = (uint8_t)*text;
    }
    memset(part, date ? ' ' : 0, width);
    stamp[10] = ' ';
    unsigned pos = 0;
    for (unsigned i = 0; i < n; i++) {
        if (date && (i == 4 || i == 6)) part[pos++] = '-';
        if (!date && i == 2) part[pos++] = ':';
        part[pos++] = value[i];
    }
    return true;
}

void clock_open(Calendar *c)
{
    SystemClock *s = &c->clock;
    s->edit = s->saved;
    s->field = 0;
    s->changed = false;
    s->replace = true;
    s->error = NULL;
    local_stamp(s, &s->edit, c->now, (uint8_t *)s->stamp);
}

static void edit_offset(SystemClock *s, int delta)
{
    int next = s->edit.offset + delta;
    s->edit.offset = next > 840 ? -720 : next < -720 ? 840 : next;
    if (!s->changed)
        local_stamp(s, &s->edit, instant(s, &s->edit), (uint8_t *)s->stamp);
}

void clock_input(Calendar *c, const char *key, ClockSave save)
{
    SystemClock *s = &c->clock;
    s->error = NULL;
    if (!strcmp(key, "clk-up") || !strcmp(key, "clk-down")) {
        unsigned step = !strcmp(key, "clk-up") ? 4 : 1;
        do s->field = (s->field + step) % 5;
        while (!s->edit.manual && (s->field == 2 || s->field == 3));
        s->replace = true;
    } else if (!strcmp(key, "clk-source")) {
        s->field = 0;
        s->changed = false;
        s->edit.manual ^= 1;
        s->edit.delta = 0;
        edit_offset(s, 0);
    } else if (!strcmp(key, "clk-minus") || !strcmp(key, "clk-plus")) {
        s->field = 1;
        edit_offset(s, !strcmp(key, "clk-minus") ? -15 : 15);
    } else if (!strcmp(key, "clk-date") || !strcmp(key, "clk-time")) {
        if (!s->edit.manual) return;
        s->field = !strcmp(key, "clk-date") ? 2 : 3;
        s->replace = true;
    } else if (!strcmp(key, "clk-bk") || !strncmp(key, "clk-type ", 9)) {
        if (!s->edit.manual || (s->field != 2 && s->field != 3)) return;
        if (!s->changed)
            local_stamp(s, &s->edit, instant(s, &s->edit), (uint8_t *)s->stamp);
        if (!digits((uint8_t *)s->stamp, s->field == 2, s->replace, key[4] == 'b' ? NULL : key + 9)) {
            s->error = s->field == 2 ? "Invalid date" : "Invalid time";
            return;
        }
        s->replace = false;
        s->changed = true;
    } else if (!strcmp(key, "clk-save")) {
        if (s->edit.manual && s->changed) {
            uint32_t local = tasc_minute((const uint8_t *)s->stamp);
            uint8_t check[16];
            if (!local || !s->host || !tasc_stamp(local - s->edit.offset, check)) {
                s->error = !s->host ? "Clock not set" : "Invalid date/time";
                return;
            }
            s->edit.delta = (int32_t)(local - s->edit.offset) - (int32_t)s->host;
        }
        if (!s->writable || !save || !save(&s->edit)) {
            s->error = "Storage error";
            return;
        }
        s->saved = s->edit;
        calendar_refresh(c);
    }
}

void clock_screen(const Calendar *c, unsigned size)
{
    const SystemClock *s = &c->clock;
    const TimePrefs *p = &s->edit;
    uint32_t utc = instant(s, p);
    bool gps = s->fix && s->allowed && !p->manual;
    bool fallback = gps && s->field == 1 && tasc_zone(s->lat, s->lon, utc) != 1440;
    int offset = fallback ? p->offset : zone(s, p, utc);
    int magnitude = offset < 0 ? -offset : offset;
    char label[16], stamp[17] = {0};
    snprintf(label, sizeof label, "UTC%c%02d:%02d", offset < 0 ? '-' : '+', magnitude / 60, magnitude % 60);
    if (s->changed) memcpy(stamp, s->stamp, 16);
    else local_stamp(s, p, utc, (uint8_t *)stamp);
    const char *hint = s->error ? s->error : !s->writable ? "Storage error" :
        !utc ? "Clock not set" : p->manual ? "Manual" : fallback ? "Fallback zone" : !gps ? "No GPS - host UTC" :
        tasc_zone(s->lat, s->lon, utc) == 1440 ? "GPS zone unknown" : "GPS synced";
    ui_clock(stamp, label, hint, s->field, !p->manual, size);
}

void calendar_open(Calendar *c)
{
    c->mode = 0;
    c->error = NULL;
    c->slot = c->due ? c->due : tasc_agenda(AGENDA_NEXT, c->records, 0, NULL, 0);
}

static void commit(Calendar *c, unsigned op, AgendaLoad load, AgendaSave save)
{
    uint8_t records[AGENDA_BYTES], stored[AGENDA_BYTES] = {0}, entry[ENTRY_BYTES];
    memcpy(records, c->records, sizeof records);
    unsigned target = c->slot;
    if (op == AGENDA_PUT) {
        memcpy(entry, c->draft, sizeof entry);
        if (c->creating) target = 0;
        uint32_t local = tasc_minute(entry);
        const TimePrefs *prefs = &c->clock.saved;
        uint32_t utc = local - zone(&c->clock, prefs, local);
        for (unsigned i = 0; i < 2; i++) utc = local - zone(&c->clock, prefs, utc);
        // Keep UTC and acknowledgement on a title-only edit, even across a
        // repeated hour or a change of position while the editor is open.
        if (target && !memcmp(c->opened_stamp, entry, 16)) {
            memcpy(entry, row(c, target), 16);
        } else if (!local || utc + zone(&c->clock, prefs, utc) != local || !tasc_stamp(utc, entry)) {
            c->error = "Invalid time";
            return;
        }
    }
    unsigned result = tasc_agenda(op, records, target, op == AGENDA_PUT ? entry : NULL, c->now);
    if (!result || result > AGENDA_SLOTS) {
        c->error = result == 19 ? "Calendar full" : result == 18 ? "Title required" : "Invalid date";
        return;
    }
    if (!c->writable || !save || !load || !save(records) || !load(stored) ||
        memcmp(stored, records, sizeof records)) {
        c->error = "Storage error";
        c->writable = false;
        return;
    }
    memcpy(c->records, records, sizeof records);
    c->slot = op == AGENDA_REMOVE ? tasc_agenda(AGENDA_NEXT, records, 0, NULL, 0) : result;
    c->mode = 0;
    calendar_refresh(c);
}

static void type_field(Calendar *c, const char *text)
{
    if (c->mode == 1) {
        uint8_t *title = c->draft + 16;
        unsigned n = 0;
        while (n < 14 && title[n]) ++n;
        if (!text) {
            if (n) title[n - 1] = 0;
        } else {
            if (c->replace) n = 0;
            if (n + strlen(text) > 14) { c->error = "14 ASCII max"; return; }
            memset(title + n, 0, 14 - n);
            memcpy(title + n, text, strlen(text));
        }
    } else if (!digits(c->draft, c->mode == 2, c->replace, text)) {
        c->error = c->mode == 2 ? "Invalid date" : "Invalid time";
        return;
    }
    c->replace = false;
}

void calendar_input(Calendar *c, const char *key, AgendaLoad load, AgendaSave save)
{
    c->error = NULL;
    if (!c->mode) {
        if (!strcmp(key, "cal-next") || !strcmp(key, "cal-prev")) {
            c->slot = tasc_agenda(key[4] == 'n' ? AGENDA_NEXT : AGENDA_PREV, c->records, c->slot, NULL, 0);
        } else if (!strcmp(key, "cal-new") || (c->slot && !strcmp(key, "cal-edit"))) {
            c->creating = key[4] == 'n';
            if (c->creating) memset(c->draft, 0, sizeof c->draft);
            else memcpy(c->draft, row(c, c->slot), sizeof c->draft);
            local_stamp(&c->clock, &c->clock.saved, c->creating ? c->now : tasc_minute(c->draft), c->draft);
            memcpy(c->opened_stamp, c->draft, 16);
            c->mode = 1;
            c->replace = true;
        } else if (c->slot && !strcmp(key, "cal-del")) c->mode = 5;
        else if (c->slot && c->slot == c->due && !strcmp(key, "cal-ack"))
            commit(c, AGENDA_ACK, load, save);
        return;
    }
    if (!strcmp(key, "cal-cancel")) c->mode = 0;
    else if (!strcmp(key, "cal-prev")) {
        c->mode = c->mode == 5 ? 0 : c->mode - 1;
        c->replace = true;
    } else if (c->mode <= 3 && (!strncmp(key, "cal-type ", 9) || !strcmp(key, "cal-bk"))) {
        type_field(c, key[4] == 'b' ? NULL : key + 9);
    } else if (c->mode == 4 && (!strcmp(key, "cal-inc") || !strcmp(key, "cal-dec"))) {
        static const uint8_t leads[] = {0, 10, 60, 255};
        for (unsigned i = 0; i < 4; i++) {
            if (c->draft[30] == leads[i]) {
                c->draft[30] = leads[(i + (key[4] == 'i' ? 1 : 3)) % 4];
                break;
            }
        }
    } else if (!strcmp(key, "cal-ok")) {
        if (c->mode >= 4) {
            commit(c, c->mode == 4 ? AGENDA_PUT : AGENDA_REMOVE, load, save);
            return;
        }
        if (c->mode == 1) {
            unsigned i = 16;
            while (i < 30 && c->draft[i] == ' ') i++;
            if (i == 30 || !c->draft[i]) { c->error = "Title required"; return; }
        }
        if (c->mode == 2) {
            uint8_t day[16];
            memcpy(day, c->draft, 10);
            memcpy(day + 10, " 00:00", 6);
            if (!tasc_minute(day)) { c->error = "Invalid date"; return; }
        }
        if (c->mode == 3 && !tasc_minute(c->draft)) { c->error = "Invalid time"; return; }
        c->mode++;
        c->replace = true;
    }
}

static unsigned count(const Calendar *c)
{
    unsigned total = 0;
    for (unsigned i = 0; i < AGENDA_BYTES; i += ENTRY_BYTES) total += !!c->records[i];
    return total;
}

void calendar_draw(const Calendar *c, unsigned size)
{
    char now[17] = {0}, stamp[17] = {0}, title[15] = {0}, hint[17] = {0};
    bool editing = c->mode && c->mode < 5;
    local_stamp(&c->clock, &c->clock.saved, c->now, (uint8_t *)now);
    unsigned lead = 0;
    if (editing || c->slot) {
        const uint8_t *item = editing ? c->draft : c->records + (c->slot - 1) * ENTRY_BYTES;
        if (editing) memcpy(stamp, item, 16);
        else local_stamp(&c->clock, &c->clock.saved, tasc_minute(item), (uint8_t *)stamp);
        memcpy(title, item + 16, 14);
        lead = item[30] | (editing ? 0u : (unsigned)item[31] << 8);
        if (!editing && c->due && c->slot == c->due) lead |= 512;
    }
    if (!c->mode) snprintf(hint, sizeof hint, "%u saved", count(c));
    ui_calendar(now, stamp, title, !c->writable ? "Storage error" : c->error ? c->error : hint,
                c->mode, lead, size);
}

void calendar_banner(const Calendar *c, unsigned size)
{
    if (!c->due) return;
    const uint8_t *item = c->records + (c->due - 1) * ENTRY_BYTES;
    char stamp[17] = {0}, title[15] = {0};
    local_stamp(&c->clock, &c->clock.saved, tasc_minute(item), (uint8_t *)stamp);
    memcpy(title, item + 16, 14);
    ui_reminder(title, stamp, size);
}

// No titles, coordinates or raw records in diagnostic output.
void calendar_report(const Calendar *c, bool open, void (*line)(const char *))
{
    const SystemClock *s = &c->clock;
    char text[112];
    snprintf(text, sizeof text, "AGENDA %u %u %u %u %lu %d %u %u %u %u %u",
             count(c), c->slot, c->mode, c->due, (unsigned long)c->now,
             zone(s, &s->saved, c->now), s->saved.manual, s->field,
             open ? s->edit.manual : s->saved.manual, s->fix && s->allowed,
             open ? !!s->error : !!c->error);
    line(text);
}
