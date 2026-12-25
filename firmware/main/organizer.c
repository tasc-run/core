// SPDX-License-Identifier: MPL-2.0
// Same freestanding service in the firmware and browser. Keep guest bytes
// separate from all policy, scheduling and durable state.
#include "organizer.h"
#include "organizer_record.h"

enum { READ = 1, WRITE = 2, NOTIFY = 4 };
enum { IT, TWELVE, DAY_FIRST, SUNDAY, QUIET, WAKE, PRIORITY, OPTIONS };
enum { LEFT = 2, ENTER, RIGHT, UP, DOWN, BACK };
static uint8_t records[ORG_BYTES], prefs[ORG_PREFS], mail[ORG_MAIL], text[80], pin[32];
static unsigned page, kind, focus, due, now, seconds, result, saved, selected;
static bool available, history, failed, read_only;
static const char *reason;
#define SAY(a,b) (prefs[IT] ? (b) : (a))
#define LINE(i) ((char *)mail + ORG_LINES + (i) * 64)
static uint8_t *row(unsigned slot) { return records + (slot - 1) * ORG_RECORD; }
static unsigned group(unsigned k) { return k == 4 ? 2 : k; }
static uint8_t *grant(unsigned k) { return prefs + 8 + (group(k) - 1) * 33; }
static void write32(uint8_t *p, unsigned v)
{
    for (unsigned i = 0; i < 4; ++i) p[i] = (uint8_t)(v >> (8 * i));
}
static void copy(void *to, const void *from, unsigned n)
{
    uint8_t *p = to;
    const uint8_t *q = from;
    for (unsigned i = 0; i < n; ++i) p[i] = q[i];
}
static void clear(void *to, unsigned n)
{
    uint8_t *p = to;
    for (unsigned i = 0; i < n; ++i) p[i] = 0;
}
static bool equal(const uint8_t *a, const uint8_t *b, unsigned n)
{
    while (n--) if (*a++ != *b++) return false;
    return true;
}
static unsigned local(unsigned t) { return t ? t + org_offset(t) : 0; }
static unsigned universal(unsigned t)
{
    if (!t) return 0;
    // Earliest instant during an overlap. No valid instant during a DST gap.
    unsigned best = 0;
    for (int d = -1; d <= 1; ++d) {
        unsigned utc = t - org_offset(t + d * 1440);
        if (local(utc) == t && (!best || utc < best)) best = utc;
    }
    return best;
}
static unsigned scheduled(const uint8_t *r)
{
    return r[4] && r[5] != 255 && !(r[6] & 3) && read32(r) ? read32(r) - r[5] : 0;
}
static void refresh(void)
{
    due = 0;
    if (prefs[QUIET] || !available) return;
    for (unsigned i = 1; i <= ORG_SLOTS; ++i) {
        const uint8_t *r = row(i);
        unsigned when = scheduled(r);
        if (!when || when > now || !(grant(r[4])[0] & NOTIFY)) continue;
        bool high = group(r[4]) == prefs[PRIORITY];
        bool prior = due && group(row(due)[4]) == prefs[PRIORITY];
        if (!due || (high != prior ? high : when < scheduled(row(due)))) due = i;
    }
}
unsigned org_count(void)
{
    unsigned n = 0;
    for (unsigned i = 1; i <= ORG_SLOTS; ++i) if (row(i)[4]) ++n;
    return n;
}
unsigned org_reset(unsigned ready)
{
    available = ready;
    read_only = false;
    due = page = kind = focus = selected = result = saved = now = seconds = 0;
    history = failed = false;
    for (unsigned i = 0; i < PRIORITY; ++i) if (prefs[i] > 1) available = false;
    if (prefs[PRIORITY] > 3) available = false;
    for (unsigned i = 1; i <= 3; ++i) if (grant(i)[0] > 7) available = false;
    for (unsigned i = 1; i <= ORG_SLOTS; ++i)
        if (row(i)[4] && !org_valid_record(row(i))) available = false;
    if (!available) clear(prefs, ORG_PREFS);
    return available;
}
// Mount policy is transient. A device preference must never enable writes
// to this medium, even if a previously granted package is still available.
void org_read_only(void)
{
    read_only = true;
    for (unsigned i = 1; i <= 3; ++i) grant(i)[0] &= READ;
    refresh();
}
uint8_t *org_records(void) { return records; }
uint8_t *org_preferences(void) { return prefs; }
uint8_t *org_mail(void) { return mail; }
uint8_t *org_text(void) { return text; }
unsigned org_page(void) { return page; }
unsigned org_focus(void) { return focus; }
unsigned org_mode(void) { return page == ORG_APP ? mail[3297] : 0; }
unsigned org_due(void) { return due; }
unsigned org_language(void) { return prefs[IT]; }
unsigned org_wake(void) { return due && prefs[WAKE]; }
const char *org_title(void) { return due ? (const char *)row(due) + 8 : ""; }
unsigned org_stamp(void) { return due ? local(read32(row(due))) : 0; }

static unsigned month_length(unsigned month)
{
    static const unsigned days[] = {31,28,31,30,31,30,31,31,30,31,30,31};
    return days[month % 12] + (month % 48 == 1);
}
static unsigned month_of(unsigned *day)
{
    unsigned month = (*day / 1461) * 48;
    *day %= 1461;
    while (*day >= month_length(month)) {
        *day -= month_length(month);
        ++month;
    }
    return month;
}
// Advance directly over missed occurrences. Keep the original day of month
// through February, and the wall time through spring's missing hour.
static unsigned following(const uint8_t *r)
{
    unsigned anchor = local(read32(r + 88) ? read32(r + 88) : read32(r));
    unsigned lead = r[5] == 255 ? 0 : r[5];
    unsigned after = now + lead > read32(r) ? now + lead : read32(r);
    if (anchor < FIRST || after >= LIMIT) return 0;
    unsigned base = local(after);
    if (base < anchor) base = anchor;
    unsigned interval = r[7] == 1 ? 1440 : 10080;
    unsigned candidate = anchor + (base - anchor) / interval * interval;
    unsigned day = (anchor - FIRST) / 1440, position = (base - FIRST) / 1440;
    unsigned m = month_of(&position);
    month_of(&day);
    unsigned start = (base - FIRST) / 1440 - position;
    for (int i = 0; i < 4; ++i) {
        if (r[7] == 3) {
            unsigned len = month_length(m++);
            candidate = FIRST + (start + (day < len ? day : len - 1)) * 1440 + anchor % 1440;
            start += len;
        }
        unsigned next = universal(candidate);
        if (next > after && next < LIMIT) return next;
        candidate += interval;
    }
    return 0;
}
static unsigned persist(unsigned slot, const uint8_t *record)
{
    uint8_t prior[ORG_RECORD];
    copy(prior, row(slot), ORG_RECORD);
    copy(row(slot), record, ORG_RECORD);
    if (!org_commit(0)) {
        copy(row(slot), prior, ORG_RECORD);
        return 5;
    }
    saved = slot;
    refresh();
    return 1;
}
static void acknowledge(uint8_t *r)
{
    r[6] |= 1;
    write32(r + 92, now);
    if (!r[7]) return;
    unsigned next = following(r);
    if (next) {
        if (!read32(r + 88)) write32(r + 88, read32(r));
        write32(r, next);
        r[6] = 0;
    }
}
static unsigned mutate(unsigned op, unsigned access)
{
    if ((access & (READ | WRITE)) != (READ | WRITE)) return 2;
    unsigned target = mail[3296];
    if (target > ORG_SLOTS || (target && group(row(target)[4]) != kind)) return 4;
    uint8_t r[ORG_RECORD] = {0};
    if (op == 2) {
        if (!target) return 4;
        unsigned outcome = persist(target, r);
        saved = 0;
        return outcome;
    }
    if (op != 1) return 4;
    if (!target) {
        for (unsigned i = 1; i <= ORG_SLOTS; ++i) if (!row(i)[4]) { target = i; break; }
        if (!target) return 3;
    }
    const uint8_t *old = row(target);
    copy(r, mail + 3200, 88);
    if (group(r[4]) != kind || (r[4] != 3 && (r[6] & 2))) return 4;
    if (r[5] != 255 && !(access & NOTIFY)) return 2;
    unsigned t = read32(r);
    unsigned utc;
    if (r[4] == 4 && !old[4]) {
        // Timer creation carries a relative duration, even across a clock
        // change. Existing records are subsequently presented as local times.
        unsigned duration = t - local(now);
        if (!duration || duration > 1440 || r[7]) return 4;
        utc = now + duration;
    } else utc = t == local(read32(old)) ? read32(old) : universal(t);
    if (t && !utc) return 4;
    write32(r, utc);
    if (!org_valid_record(r)) return 4;
    if (utc == read32(old) && r[7] == old[7]) copy(r + 88, old + 88, 8);
    if (((r[6] & 1) && !(old[6] & 1)) || ((r[6] & 2) && !(old[6] & 2) && r[7])) acknowledge(r);
    return persist(target, r);
}
static const char *name(unsigned k)
{
    switch (k) {
    case 1: return SAY("Calendar", "Calendario");
    case 2: return SAY("Clock", "Orologio");
    case 3: return SAY("Tasks", "Attivita");
    case 4: return SAY("Notifications", "Notifiche");
    default: return SAY("Preferences", "Preferenze");
    }
}
static void append(unsigned line, const char *s)
{
    char *p = LINE(line);
    unsigned i = 0;
    while (p[i]) ++i;
    while (*s && i < 63) p[i++] = *s++;
    if (*s) while (i && ((uint8_t)*s & 192) == 128) { --i; --s; }
    p[i] = 0;
}
static void keys(const char *l, const char *c, const char *r)
{
    append(9, l); append(10, c); append(11, r);
}
static void format_time(unsigned t)
{
    t = local(t);
    if (!t || t < FIRST) return;
    unsigned day = (t - FIRST) / 1440;
    unsigned m = month_of(&day);
    unsigned h = t / 60 % 24;
    unsigned a = day + 1, b = m % 12 + 1;
    if (!prefs[DAY_FIRST]) { unsigned v = a; a = b; b = v; }
    unsigned hr = prefs[TWELVE] ? (h + 11) % 12 + 1 : h;
    char value[] = {'0'+a/10,'0'+a%10,'/','0'+b/10,'0'+b%10,' ',
                    '0'+hr/10,'0'+hr%10,':','0'+t%60/10,'0'+t%10,0};
    append(5, value);
    if (prefs[TWELVE]) append(5, h < 12 ? " AM" : " PM");
}
static unsigned choose(unsigned index, unsigned n, unsigned action)
{
    if (action == UP || action == LEFT || action == 11) return (index + n - 1) % n;
    if (action == DOWN || action == RIGHT || action == 10) return (index + 1) % n;
    return index;
}
static bool visible(unsigned i)
{
    uint8_t *r = row(i);
    if (!r[4]) return false;
    return history ? (r[6] & 1) || read32(r + 92) : scheduled(r) && scheduled(r) <= now;
}
static void inbox(unsigned action)
{
    if (action == RIGHT) { history = !history; selected = 0; }
    if (selected && !visible(selected)) selected = 0;
    if (selected && !history && action == ENTER) {
        uint8_t r[ORG_RECORD];
        copy(r, row(selected), ORG_RECORD);
        acknowledge(r);
        failed = persist(selected, r) != 1;
        if (!failed) selected = due;
    }
    if (!selected || action == LEFT || action == DOWN || action == UP || action == 10 || action == 11) {
        for (unsigned j = 1; j <= ORG_SLOTS; ++j) {
            unsigned i = 1 + (selected + ORG_SLOTS - 1 + ((action == UP || action == 11) ? ORG_SLOTS-j : j)) % ORG_SLOTS;
            if (visible(i)) { selected = i; break; }
        }
    }
}
static void draw(void)
{
    clear(mail, sizeof mail);
    const char *next = SAY("Next","Avanti"), *ok = SAY("Open","Apri"), *back = SAY("Back","Esci");
    const char *yn[] = {SAY("Off","No"), SAY("On","Si")};
    if (page == ORG_MENU) {
        append(0, SAY("Organizer","Agenda"));
        for (unsigned i = 0; i < 5; ++i) {
            append(i+1, focus == i ? "> " : "  "); append(i+1, name(i+1));
        }
        append(7, prefs[QUIET] ? SAY("Do not disturb","Non disturbare") : "");
        keys(SAY("Prev","Prima"), ok, next);
    } else if (page == ORG_SETTINGS) {
        append(0, name(5));
        const char *labels[] = {SAY("Language","Lingua"), SAY("Clock","Ora"), SAY("Date","Data"),
            SAY("Week","Settimana"), SAY("Quiet","Silenzio"), SAY("Wake","Risveglio"),
            SAY("Priority","Priorita"), SAY("App permissions","Permessi app")};
        const char *values[] = {prefs[IT] ? "IT" : "EN", prefs[TWELVE] ? "12h" : "24h",
            prefs[DAY_FIRST] ? "DD/MM" : "MM/DD", prefs[SUNDAY] ? SAY("Sun","Dom") : SAY("Mon","Lun"),
            yn[prefs[QUIET]], yn[prefs[WAKE]], prefs[PRIORITY] ? name(prefs[PRIORITY]) : "-", ""};
        unsigned start = focus >= 7 ? 1 : 0;
        for (unsigned i = start; i < 7 + start; ++i) {
            unsigned n = i - start + 1;
            append(n, focus == i ? "> " : "  "); append(n, labels[i]); append(n, " "); append(n, values[i]);
        }
        append(8, focus == 7 ? SAY("Saved on device","Salvato sul device")
                            : SAY("More: App permissions","Altro: Permessi app"));
        keys(SAY("Prev","Prima"), focus == 7 ? ok : SAY("Change","Cambia"), next);
    } else if (page == ORG_GRANTS || page == ORG_CONSENT) {
        append(0, name(kind));
        append(1, SAY("Release fingerprint","Impronta versione"));
        const char *hex = "0123456789abcdef";
        char id[17] = {0};
        for (unsigned i = 0; i < 8; ++i) { id[i*2] = hex[pin[i]>>4]; id[i*2+1] = hex[pin[i]&15]; }
        append(2, id);
        if (read_only) {
            append(4, SAY("Read-only cartridge","Solo lettura"));
            if (page == ORG_CONSENT) {
                append(5, SAY("Read this category?", "Aprire la categoria?"));
                keys(back, SAY("Read","Leggi"), "");
            } else {
                append(6, SAY("Read ","Lettura ")); append(6, yn[grant(kind)[0] & READ]);
                keys("", SAY("Toggle","Cambia"), next);
            }
        } else if (page == ORG_CONSENT) {
            append(4, SAY("Read, write and send","Lettura, scrittura"));
            append(5, SAY("notifications?","e notifiche?"));
            append(7, SAY("This app category only","Solo questa categoria"));
            keys(back, SAY("Allow","Accetta"), SAY("Read","Leggi"));
        } else {
            const char *labels[] = {SAY("Read ","Lettura "), SAY("Write ","Scrittura "), SAY("Notify ","Notifiche ")};
            for (unsigned i = 0; i < 3; ++i) {
                append(i+4, focus == i ? "> " : "  "); append(i+4, labels[i]);
                append(i+4, yn[(grant(kind)[0] >> i) & 1]);
            }
            append(8, SAY("Next switches app","Avanti cambia app"));
            keys(SAY("Select","Scegli"), SAY("Toggle","Cambia"), next);
        }
    } else if (page == ORG_INBOX) {
        append(0, history ? SAY("History","Cronologia") : name(4));
        if (selected) {
            uint8_t *r = row(selected);
            append(1, name(group(r[4])));
            const uint8_t *title = r+8;
            for (unsigned line = 3; line <= 4 && *title; ++line) {
                unsigned n = 0;
                for (unsigned cells = 0; cells < 21 && *title; ++cells) {
                    unsigned width = *title < 128 ? 1 : *title < 224 ? 2 : *title < 240 ? 3 : 4;
                    if (n + width > 60) break;
                    copy(LINE(line)+n, title, width);
                    title += width;
                    n += width;
                }
                if (line == 4 && *title) append(line, "...");
            }
            format_time(history && read32(r+92) ? read32(r+92) : read32(r));
        } else append(3, SAY("Nothing here","Nessun avviso"));
        if (prefs[QUIET]) append(7, SAY("Do not disturb","Non disturbare"));
        keys(next, history || !selected ? "" : SAY("Dismiss","Chiudi"), history ? SAY("Inbox","Avvisi") : SAY("History","Storico"));
    } else {
        append(0, SAY("Organizer","Agenda"));
        append(3, reason);
        keys(back, "OK", "");
    }
    if (failed) { LINE(8)[0] = 0; append(8, SAY("Could not save","Errore salvataggio")); }
}
static void error(const char *message)
{
    page = ORG_ERROR;
    reason = message;
    draw();
}
static void guest(unsigned action)
{
    unsigned access = grant(kind)[0];
    if (!(access & READ) || !equal(pin, grant(kind)+1, 32)) {
        error(SAY("Access denied","Accesso negato")); return;
    }
    for (unsigned pass = 0; pass <= 1; ++pass) {
        clear(mail, sizeof mail);
        write32(mail, now); write32(mail + 4, local(now)); write32(mail + 8, seconds);
        copy(mail + 12, prefs, 4);
        mail[16] = access; mail[17] = result; mail[18] = saved;
        if (action == 8) copy(mail+20, text, 79);
        for (unsigned i = 0; i < 5; ++i) write32(mail+100+i*4, now + org_world(i, now));
        for (unsigned i = 1; i <= ORG_SLOTS; ++i) {
            uint8_t *r = row(i);
            if (group(r[4]) != kind) continue;
            uint8_t *p = mail + 128 + (i-1)*ORG_RECORD;
            copy(p, r, 88); write32(p, local(read32(r)));
        }
        result = saved = 0;
        int op = org_dispatch(action, mail);
        if (op == 0) {
            for (unsigned i = 0; i < 12; ++i) LINE(i)[63] = 0;
            if (mail[3297] > 2) mail[3297] = 0;
            if (pass && read_only) {
                LINE(8)[0] = 0;
                append(8, SAY("Read-only cartridge","Solo lettura"));
            }
            return;
        }
        if (op == 3) { page = ORG_MENU; focus = kind - 1; draw(); return; }
        // Only a foreground user event can submit a mutation. Never replay it.
        if (pass || action < 2 || (op != 1 && op != 2)) break;
        result = mutate(op, access);
        action = 0;
    }
    error(SAY("App stopped","App interrotta"));
}
static bool change(uint8_t *where, unsigned value, bool bind)
{
    uint8_t old[ORG_PREFS];
    copy(old, prefs, ORG_PREFS);
    *where = (uint8_t)value;
    if (bind) copy(where+1, pin, 32);
    failed = !org_commit(1);
    if (failed) copy(prefs, old, ORG_PREFS);
    refresh();
    return !failed;
}
void org_open(unsigned target)
{
    failed = history = false;
    result = saved = focus = 0;
    if (!available) { error(SAY("Storage unavailable","Archivio non valido")); return; }
    if (!target) page = ORG_MENU;
    else if (target == 4) { page = ORG_INBOX; selected = due; inbox(0); }
    else if (target == 5) page = ORG_SETTINGS;
    else {
        if (!now) { error(SAY("Set the clock first","Imposta data e ora")); return; }
        int k = org_launch(target, pin);
        if (k < 1 || k > 3 || (target != 6 && (int)target != k)) {
            error(SAY("Install in App Manager","Installa in App Manager")); return;
        }
        kind = (unsigned)k;
        if (!equal(pin, grant(kind)+1, 32)) page = ORG_CONSENT;
        else { page = ORG_APP; guest(1); return; }
    }
    draw();
}
unsigned org_action(unsigned action)
{
    if (page == ORG_APP) { guest(action); return 0; }
    if (action == BACK || (page == ORG_CONSENT && action == LEFT) || page == ORG_ERROR) {
        if (page == ORG_MENU || !available) return 1;
        if (page == ORG_GRANTS) { page = ORG_SETTINGS; focus = 7; draw(); }
        else org_open(0);
        return 0;
    }
    if (page == ORG_MENU) {
        focus = choose(focus, 5, action);
        if (action == ENTER) { org_open(focus + 1); return 0; }
    } else if (page == ORG_SETTINGS) {
        focus = choose(focus, 8, action);
        if (action == ENTER) {
            if (focus < OPTIONS) change(prefs + focus, (prefs[focus]+1) % (focus == PRIORITY ? 4 : 2), false);
            else { page = ORG_GRANTS; kind = 1; focus = 0; copy(pin, grant(kind)+1, 32); }
        }
    } else if (page == ORG_GRANTS) {
        if (action == RIGHT) { kind = kind % 3 + 1; focus = 0; copy(pin, grant(kind)+1, 32); }
        else if (action == ENTER) {
            unsigned next = grant(kind)[0] ^ (1u << focus);
            if (focus == 0 && !(next & READ)) next = 0;
            if (focus && next) next |= READ;
            change(grant(kind), next, false);
        } else if (!read_only) focus = choose(focus, 3, action == LEFT ? DOWN : action);
    } else if (page == ORG_CONSENT && (action == ENTER || action == RIGHT)) {
        if (change(grant(kind), !read_only && action == ENTER ? 7 : READ, true)) { page = ORG_APP; guest(1); return 0; }
    } else if (page == ORG_INBOX) inbox(action);
    draw();
    return 0;
}
unsigned org_time(unsigned utc, unsigned tick)
{
    bool changed = now != utc || seconds != tick;
    now = utc; seconds = tick;
    refresh();
    return changed;
}
