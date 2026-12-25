// SPDX-License-Identifier: MPL-2.0
// The real service talks to a scripted, deliberately untrusted guest.
#include "core.h"
#include "organizer.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

enum { LEFT = 2, ENTER, RIGHT, UP, DOWN, BACK };
enum { READ = 1, MODIFY = 2, NOTIFY = 4 };
enum { CALENDAR_APP = 1, CLOCK_APP, TASKS_APP, INBOX, PREFERENCES };
static unsigned release, calls, commits, op, slot;
static bool fail, rome, replay;
static uint8_t proposal[ORG_RECORD], input[3200];
static uint8_t *row(unsigned n) { return org_records() + (n-1) * ORG_RECORD; }
static uint8_t *grant(unsigned kind) { return org_preferences() + 8 + (kind-1) * 33; }
static const char *line(unsigned n) { return (const char *)org_mail() + ORG_LINES + n * 64; }
static unsigned minute(const char *s)
{
    unsigned v = tasc_minute((const uint8_t *)s);
    assert(v);
    return v;
}
static void put(uint8_t *p, uint32_t v) { memcpy(p, &v, 4); }
static unsigned get(const uint8_t *p) { uint32_t v; memcpy(&v, p, 4); return v; }
static void entry(uint8_t *r, unsigned k, const char *when, const char *title)
{
    memset(r, 0, ORG_RECORD);
    r[4] = k;
    if (when) put(r, minute(when));
    else r[5] = 255;
    assert(strlen(title) < 80);
    strcpy((char *)r + 8, title);
}
static void setup(void)
{
    memset(org_records(), 0, ORG_BYTES);
    memset(org_preferences(), 0, ORG_PREFS);
    memset(proposal, 0, sizeof proposal);
    release = 1;
    calls = commits = op = slot = 0;
    fail = rome = replay = false;
    assert(org_reset(1));
}

int org_offset(unsigned utc) { return rome ? tasc_zone(41902800, 12496400, utc) : 0; }
int org_world(unsigned index, unsigned utc) { (void)utc; return 60 * (int)index; }
int org_launch(unsigned kind, uint8_t *pin)
{
    memset(pin, release, 32);
    return kind == 6 ? CLOCK_APP : (int)kind;
}
int org_commit(unsigned preferences)
{
    assert(preferences < 2);
    ++commits;
    return !fail;
}
int org_dispatch(unsigned action, uint8_t *mail)
{
    ++calls;
    memcpy(input, mail, sizeof input);
    if (!op) return 0;
    memcpy(mail+3200, proposal, ORG_RECORD);
    mail[3296] = slot;
    int response = (int)op;
    if (!replay) op = 0;
    (void)action;
    return response;
}
static void submit(unsigned operation, unsigned target, unsigned expected)
{
    unsigned before = calls;
    op = operation; slot = target;
    org_action(ENTER);
    assert(calls == before + 2 && org_page() == ORG_APP);
    assert(input[17] == expected);
}

static void consent(void)
{
    setup();
    org_open(CALENDAR_APP);
    assert(org_page() == ORG_ERROR && !calls);
    org_time(minute("2028-01-02 12:00"), 30);
    org_open(CALENDAR_APP);
    assert(org_page() == ORG_CONSENT && !calls);
    org_action(LEFT);
    assert(org_page() == ORG_MENU && !calls && !commits);
    org_open(CALENDAR_APP);
    fail = true;
    org_action(ENTER);
    assert(org_page() == ORG_CONSENT && !calls && !*grant(1));
    fail = false;
    org_action(RIGHT);
    assert(org_page() == ORG_APP && calls == 1 && input[16] == READ);
    entry(proposal, 1, "2028-01-02 13:15", "Read only");
    submit(1, 0, 2);
    assert(!org_count());
    ++release;
    org_open(CALENDAR_APP);
    assert(org_page() == ORG_CONSENT);
    org_action(ENTER);
    assert(input[16] == (READ | MODIFY | NOTIFY));
    org_open(PREFERENCES);
    org_action(UP); org_action(ENTER);
    assert(org_page() == ORG_GRANTS);
    org_action(ENTER);
    assert(!*grant(1));
    unsigned before = calls;
    org_open(CALENDAR_APP);
    assert(org_page() == ORG_ERROR && before == calls);
}

static void isolation(void)
{
    setup();
    entry(row(1), 1, "2028-01-02 09:00", "Calendar");
    entry(row(2), 2, "2028-01-02 11:00", "Alarm");
    entry(row(3), 3, NULL, "Task");
    entry(row(4), 4, "2028-01-02 12:00", "Timer");
    put(row(1)+92, minute("2028-01-01 09:00"));
    org_time(minute("2028-01-02 10:00"), 7);
    org_open(CALENDAR_APP); org_action(ENTER);
    assert(!memcmp(input + 128, row(1), 88));
    assert(!memcmp(input + 128 + 88, (uint8_t[ORG_BYTES]){0}, ORG_BYTES - 88));
    assert(get(input + 8) == 7 && get(input + 116) == get(input) + 240);
    const unsigned before = commits;
    submit(2, 0, 4);
    submit(2, 3, 4);
    submit(2, 33, 4);
    entry(proposal, 3, NULL, "Wrong category");
    submit(1, 1, 4);
    entry(proposal, 1, "2028-01-02 13:15", "Caffè ☕");
    submit(1, 3, 4);
    proposal[6] = 2;
    submit(1, 1, 4);
    proposal[6] = 0;
    proposal[8] = 0xc0;
    submit(1, 1, 4);
    proposal[8] = 'C';
    *grant(1) &= ~NOTIFY;
    submit(1, 1, 2);
    assert(commits == before && org_count() == 4);
    *grant(1) |= NOTIFY;
    fail = true;
    submit(1, 1, 5);
    assert(!strcmp((char *)row(1)+8, "Calendar"));
    fail = false;
    submit(1, 1, 1);
    assert(!strcmp((char *)row(1)+8, "Caffè ☕"));
    submit(2, 1, 1);
    assert(org_count() == 3);
    org_open(6); org_action(ENTER);
    assert(input[128 + ORG_RECORD + 4] == 2 && input[128 + 3*ORG_RECORD + 4] == 4);
    assert(!input[128 + 2*ORG_RECORD + 4]);
    op = 1;
    org_action(0);
    assert(org_page() == ORG_ERROR && org_count() == 3);
    op = 0;
    org_open(CALENDAR_APP);
    replay = true; op = 1; slot = 0;
    org_action(ENTER);
    assert(org_page() == ORG_ERROR && org_count() == 4);
    replay = false; op = 0;
    for (unsigned i = 5; i <= ORG_SLOTS; ++i) entry(row(i), 3, NULL, "Full");
    org_open(CALENDAR_APP);
    submit(1, 0, 3);
    assert(org_count() == ORG_SLOTS);
}

static void recurrence(void)
{
    setup();
    org_time(minute("2028-01-31 08:00"), 0);
    org_open(CALENDAR_APP); org_action(ENTER);
    entry(proposal, 1, "2028-01-31 08:00", "End of month");
    proposal[7] = 3;
    submit(1, 0, 1);
    assert(org_due() == 1);
    org_open(INBOX); org_action(ENTER);
    assert(!org_due() && get(row(1)) == minute("2028-02-29 08:00"));
    assert(get(row(1)+88) == minute("2028-01-31 08:00"));
    org_time(minute("2028-02-29 08:00"), 0);
    org_open(INBOX); org_action(ENTER);
    assert(get(row(1)) == minute("2028-03-31 08:00"));
    org_time(minute("2029-01-01 00:00"), 0);
    org_open(INBOX); org_action(ENTER);
    assert(get(row(1)) == minute("2029-01-31 08:00"));

    setup();
    rome = true;
    org_time(minute("2028-03-25 01:30"), 0);
    org_open(CALENDAR_APP); org_action(ENTER);
    entry(proposal, 1, "2028-03-26 02:30", "Gap");
    submit(1, 0, 4);
    entry(proposal, 1, "2028-03-25 02:30", "Daily");
    proposal[7] = 1;
    submit(1, 0, 1);
    assert(org_due() == 1 && get(row(1)) == minute("2028-03-25 01:30"));
    org_open(INBOX); org_action(ENTER);
    assert(get(row(1)) == minute("2028-03-27 00:30"));
    org_open(CALENDAR_APP);
    entry(proposal, 1, "2028-10-29 02:30", "Overlap");
    submit(1, 0, 1);
    assert(get(row(2)) == minute("2028-10-29 00:30"));
    entry(proposal, 1, "2028-03-25 02:40", "Weekly");
    proposal[5] = 10;
    proposal[7] = 2;
    submit(1, 0, 1);
    assert(org_due() == 3);
    org_open(INBOX); org_action(ENTER);
    assert(get(row(3)) == minute("2028-04-01 00:40"));
}

static void elapsed_and_silent(void)
{
    setup();
    rome = true;
    org_time(minute("2028-03-26 00:55"), 0);
    org_open(CLOCK_APP); org_action(ENTER);
    entry(proposal, 4, "2028-03-26 02:10", "15 minutes");
    submit(1, 0, 1);
    assert(get(row(1)) == minute("2028-03-26 01:10"));
    org_time(minute("2028-10-29 00:55"), 0);
    entry(proposal, 4, "2028-10-29 03:10", "Second 15 minutes");
    submit(1, 0, 1);
    assert(get(row(2)) == minute("2028-10-29 01:10"));
    org_open(TASKS_APP); org_action(ENTER);
    entry(proposal, 3, "2028-10-29 10:00", "Daily task");
    proposal[5] = 255; proposal[7] = 1;
    submit(1, 0, 1);
    proposal[6] = 2;
    submit(1, 3, 1);
    assert(get(row(3)) == minute("2028-10-30 09:00") && !row(3)[6]);
    setup();
    entry(row(1), 1, "2028-10-29 10:00", "Ricordati di acquistare il tè preferito");
    org_time(minute("2028-10-29 10:00"), 0);
    org_open(INBOX);
    assert(strlen(line(3)) == 21 && strstr(line(4), "tè"));
}

static void notifications(void)
{
    setup();
    uint8_t *prefs = org_preferences();
    entry(row(1), 1, "2028-12-31 09:00", "Meeting");
    entry(row(2), 4, "2028-12-31 10:00", "Timer");
    entry(row(3), 3, "2028-12-31 08:00", "Done");
    row(3)[6] = 2;
    const unsigned now = minute("2028-12-31 10:00");
    org_time(now, 0);
    assert(!org_due());
    *grant(1) = *grant(2) = *grant(3) = 7;
    org_time(now, 1);
    assert(org_due() == 1 && !org_wake());
    prefs[5] = 1;
    prefs[6] = 2;
    org_time(now, 2);
    assert(org_due() == 2 && org_wake() && !strcmp(org_title(), "Timer"));
    prefs[4] = 1;
    org_time(now, 3);
    assert(!org_due() && !org_wake());
    prefs[4] = 0;
    org_time(now, 4);
    org_open(INBOX);
    assert(!strcmp(line(3), "Timer"));
    fail = true;
    org_action(ENTER);
    assert(org_due() == 2 && !row(2)[6] && !strcmp(line(8), "Could not save"));
    fail = false;
    org_action(ENTER);
    assert(org_due() == 1 && get(row(2)+92) == now);
    org_action(RIGHT);
    assert(!strcmp(line(0), "History") && !strcmp(line(3), "Timer"));
    assert(org_reset(1));
    org_time(now, 0);
    assert(org_due() == 1);
    org_open(INBOX); org_action(ENTER);
    assert(!org_due() && !org_wake());
    org_open(PREFERENCES);
    org_action(ENTER); org_action(DOWN); org_action(ENTER); org_action(DOWN); org_action(ENTER);
    assert(org_language() && prefs[1] && prefs[2]);
    org_open(INBOX); org_action(RIGHT);
    assert(!strcmp(line(0), "Cronologia") && !strcmp(line(5), "31/12 10:00 AM"));
    prefs[3] = 255;
    assert(!org_reset(1));
    org_open(INBOX);
    assert(org_page() == ORG_ERROR);
}

int main(void)
{
    consent();
    isolation();
    recurrence();
    notifications();
    elapsed_and_silent();
    printf("PASS Organizer Core %u consent, isolation, recovery, recurrence, DST, scheduler and notifications\n",
           (unsigned)tasc_identity());
}
