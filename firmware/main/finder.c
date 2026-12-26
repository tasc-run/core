// SPDX-License-Identifier: MPL-2.0
#include "finder.h"
#include "core.h"
#include <string.h>

// The cores own transitions. This adapter delivers local controls, elapsed
// time and simulated Bluetooth events. No radio, key or location access.
enum { BEGIN = 1, REQUEST, APPROVE, CANCEL, PAUSE_LINK, RESUME_LINK, FORGET,
       RETURN_PHONE, AWAY, SCAN, RING, STOP_RING, EXPIRE, BLOCK, CLEAR_SCAN };
enum { OFF, WINDOW, PENDING, NEARBY, SEPARATED, ALERT, PAUSED };
enum { RINGING = 64, FOUND = 128 };

static unsigned phase(const Finder *f) { return f->state & 15; }

static bool step(Finder *f, unsigned event, unsigned phone)
{
    uint32_t next = tasc_find(f->state, event, phone);
    if (next == UINT32_MAX) return false;
    f->state = next;
    if (phase(f) < NEARBY || phase(f) == PAUSED) f->mesh = false;
    return true;
}

// Enabling requires local approval with the paired phone present. A user
// holding the device can always turn the network off after separation.
bool finder_mesh(Finder *f)
{
    if (!f->blocked && (f->mesh || phase(f) == NEARBY)) f->mesh = !f->mesh;
    return f->mesh;
}

// Debug transport for the simulator. No positions or secrets on the UART.
// Arguments are fixed-width decimal fields (flags, seconds, relay count).
unsigned finder_route(const Finder *f, const char *input)
{
    if (!f->mesh || f->blocked || strlen(input) != 9) return 0;
    unsigned flags = 0, age = 0;
    for (unsigned i = 0; i < 9; ++i) {
        if (input[i] < '0' || input[i] > '9') return 0;
        unsigned digit = (unsigned)(input[i] - '0');
        if (i < 4) flags = flags * 10 + digit;
        else if (i < 8) age = age * 10 + digit;
        else return tasc_find_route(flags, age, digit);
    }
    return 0;
}

bool finder_timed(const Finder *f)
{
    return phase(f) == WINDOW || phase(f) == PENDING || phase(f) == SEPARATED ||
           (f->state & (RINGING | FOUND));
}

void finder_leave(Finder *f)
{
    if (phase(f) == WINDOW || phase(f) == PENDING) step(f, CANCEL, 0);
}

bool finder_tick(Finder *f, uint32_t now, bool blocked)
{
    uint32_t before = f->state;
    bool previous = f->blocked;
    f->blocked = blocked || f->guest;
    if (f->blocked) step(f, BLOCK, 0);
    if ((phase(f) == WINDOW || phase(f) == PENDING) && now - f->opened >= 60000) step(f, EXPIRE, 0);
    if (phase(f) == SEPARATED && now - f->left >= 30000) step(f, EXPIRE, 0);
    if ((f->state & RINGING) && now - f->rang >= 12000) step(f, STOP_RING, 0);
    if ((f->state & FOUND) && now - f->found >= 15000) step(f, CLEAR_SCAN, 0);
    return before != f->state || previous != f->blocked;
}

bool finder_action(Finder *f, uint32_t now, unsigned selection)
{
    if (f->blocked) return true;
    switch (phase(f)) {
    case OFF:
        if (selection) return true;
        if (step(f, BEGIN, 0)) f->opened = now;
        break;
    case WINDOW:
        step(f, CANCEL, 0);
        return selection != 0;
    case PENDING:
        step(f, selection ? APPROVE : CANCEL, 0);
        break;
    case PAUSED:
        step(f, selection ? FORGET : RESUME_LINK, 0);
        break;
    default:
        step(f, selection ? FORGET : (f->state & RINGING) ? STOP_RING : PAUSE_LINK, 0);
        break;
    }
    return false;
}

const char *finder_peer(Finder *f, uint32_t now, const char *request)
{
    static const char denied[] = "LINK unavailable";
    if (f->blocked) return denied;
    const char *sep = strchr(request, '-');
    if (!sep || (sep[1] != '1' && sep[1] != '2') || sep[2]) return denied;
    unsigned phone = sep[1] - '0';
    if (!strncmp(request, "safety-", 7)) {
        return phase(f) == ALERT && ((f->state >> 4) & 3) != phone ? "LINK alert" : denied;
    }
    static const struct { const char *verb; unsigned event; const char *reply; } operations[] = {
        { "request-", REQUEST, "LINK pending" }, { "scan-", SCAN, "LINK found" },
        { "ring-", RING, "LINK ringing" }, { "away-", AWAY, "LINK away" },
        { "return-", RETURN_PHONE, "LINK nearby" },
    };
    for (unsigned i = 0; i < sizeof operations / sizeof operations[0]; ++i) {
        if (strncmp(request, operations[i].verb, (size_t)(sep-request)+1)) continue;
        unsigned event = operations[i].event;
        if (!step(f, event, phone)) return denied;
        if (event == AWAY) f->left = now;
        if (event == SCAN) f->found = now;
        if (event == RING) f->rang = now;
        return operations[i].reply;
    }
    return denied;
}
