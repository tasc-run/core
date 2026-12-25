// SPDX-License-Identifier: MPL-2.0
#include "peripherals.h"
#include "capabilities.h"
#include <stdio.h>
#include <string.h>

// The UART adapter and Wasm callbacks run on the same event loop. Radio buffers
// are volatile and per network. No routing between protocols or replay on boot.
typedef struct {
    char input[RADIO_TEXT + 1], output[RADIO_TEXT + 1];
    unsigned sequence, status;
    uint32_t queued;
    bool picked, location_message;
    int32_t lat, lon;
} Radio;
static Radio radios[2];
static uint32_t (*ticks)(void);
static Receiver fix;
static const BoardSensors *board;
static bool onboard, replay, blocked, asleep;
static uint32_t heartbeat;
static unsigned port; // 0 off, 1 virtual, 2 Meshtastic, 3 MeshCore

static uint32_t now(void) { return ticks ? ticks() : 0; }

void peripherals_attach(const BoardSensors *sensors) { board = sensors; }
bool peripherals_active(void) { return onboard || replay; }
bool peripherals_exclusive(void) { return onboard || port >= 2; }
const Receiver *peripherals_receiver(void) { return peripherals_active() ? &fix : NULL; }

static void stop_receiver(void)
{
    if (onboard) board->stop();
    replay = onboard = false;
    memset(&fix, 0, sizeof fix);
    device_gnss(false);
}

void peripherals_power(uint32_t power)
{
    asleep = (power & POWER_SLEEPING) != 0;
    blocked = asleep || (power & POWER_SENSORS_BLOCKED);
    if (blocked && peripherals_active()) stop_receiver();
    peripherals_poll();
}

void peripherals_reset(uint32_t (*millis)(void))
{
    if (onboard) board->stop();
    ticks = millis;
    port = 0;
    board = NULL;
    onboard = replay = blocked = asleep = false;
    memset(&fix, 0, sizeof fix);
    memset(radios, 0, sizeof radios);
    device_disable(FEATURE_LORA);
}

static bool start_receiver(unsigned baud)
{
    if (blocked || !board || onboard || replay || !board->start(baud)) return false;
    onboard = true;
    heartbeat = now();
    device_gnss(true);
    if (!(device_enabled() & FEATURE_GNSS)) {
        stop_receiver();
        return false;
    }
    receiver_lost(&fix);
    return true;
}

static void select_port(unsigned next)
{
    if (port >= 2 || next >= 2 || replay) stop_receiver();
    memset(radios, 0, sizeof radios);
    port = next;
    device_radio(port != 0);
}

void peripherals_sample(bool present, int32_t lat, int32_t lon)
{
    if (peripherals_exclusive()) return;
    replay = false;
    memset(&fix, 0, sizeof fix);
    fix.status = present ? 2 : 0;
    fix.lat = present ? lat : 0;
    fix.lon = present ? lon : 0;
    fix.stamp = now();
}

static int location(void)
{
    if (!port && !onboard) return 0;
    receiver_expire(&fix, now());
    if (fix.status && !(device_enabled() & FEATURE_GNSS)) return 4;
    return fix.status;
}

static void expire(Radio *r)
{
    if (r->status == 1 && (now() - r->queued >= 30000 || !(device_enabled() & FEATURE_LORA) ||
        (r->location_message && (location() != 2 || fix.lat != r->lat || fix.lon != r->lon)))) {
        r->status = 4;
        r->lat = r->lon = 0;
        memset(r->output, 0, sizeof r->output);
    }
}

void peripherals_poll(void)
{
    if (onboard && (now() - heartbeat >= 60000 || !board->read(&fix, now()))) stop_receiver();
    if (peripherals_active()) receiver_expire(&fix, now());
    if (!port) return;
    for (unsigned i = 0; i < 2; i++) expire(&radios[i]);
}

int32_t peripherals_call(DeviceEvent *e, uint32_t declared, int service, int field, int value)
{
    if (service == 1) {
        int state = declared & FEATURE_GNSS ? location() : 4;
        if (!field) return state;
        if (field == 3) return state && state != 4 ? (port == 1 ? 1 : 2) : 0;
        if (state != 2) return INT32_MIN;
        return field == 1 ? fix.lat : field == 2 ? fix.lon : INT32_MIN;
    }
    if (service < 2 || service > 3) return 0;
    if (!(declared & FEATURE_LORA)) return field ? 0 : 4;
    if (port != 1 && (unsigned)service != port) return 0;
    if (!(device_enabled() & FEATURE_LORA)) return field ? 0 : 4;
    Radio *r = &radios[service - 2];
    expire(r);
    if (!field) return port == 1 ? 1 : 2;
    if (field >= 1 && field <= 16 && (value == 0 || value == 16 || value == 32))
        return r->input[value + field - 1];
    if (field == 17) return (int32_t)r->sequence;
    if (field == 18) return (int32_t)r->status;
    if (field == 19) return r->location_message ? (int32_t)r->status : 0;
    if (!e->send || e->committed || (e->network && e->network != service)) return 0;
    if (field == 32 && value >= 32 && value <= 126 && e->length < RADIO_TEXT) {
        e->network = (uint8_t)service;
        e->text[e->length++] = (char)value;
        return 1;
    }
    if (field != 33 || !e->length || value != e->length || r->status == 1) return -1;
    if (port >= 2 && !strncmp(e->text, "TEST ", 5)) return 0;
    e->location_message = port == 1 ? !strncmp(e->text, "TEST SOS ", 9) : !strncmp(e->text, "SOS ", 4);
    if (e->location_message && (location() != 2 || !(declared & FEATURE_GNSS))) return 0;
    e->committed = true;
    return 1;
}

void peripherals_commit(DeviceEvent *e, bool ok)
{
    if (ok && e->committed) {
        Radio *r = &radios[e->network - 2];
        memcpy(r->output, e->text, sizeof r->output);
        r->location_message = e->location_message;
        r->lat = r->location_message ? fix.lat : 0;
        r->lon = r->location_message ? fix.lon : 0;
        r->queued = now();
        r->picked = false;
        r->status = 1;
    }
    memset(e, 0, sizeof *e);
}

static int hex(char c)
{
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static bool receive(Radio *r, const char *text)
{
    size_t n = strlen(text);
    if (!n || n % 2 || n > RADIO_TEXT * 2) return false;
    char message[RADIO_TEXT + 1] = {0};
    for (size_t i = 0; i < n; i += 2) {
        int a = hex(text[i]), b = hex(text[i+1]), c = a * 16 + b;
        if (a < 0 || b < 0 || c < 32 || c > 126) return false;
        message[i/2] = (char)c;
    }
    memcpy(r->input, message, sizeof message);
    if (++r->sequence == 0) r->sequence = 1;
    return true;
}

bool peripherals_command(const char *command, void (*line)(const char *))
{
    // Drain queued loss or motion before replying to a fix, poll or final
    // consent check. Never acknowledge a snapshot taken before the read.
    if (onboard) peripherals_poll();
    if (!strncmp(command, "board ", 6)) {
        const char *op = command + 6;
        if (!strcmp(op, "status")) {
            if (onboard && !port) heartbeat = now();
            static const char *const states[] = {"off", "searching", "fresh", "stale", "blocked"};
            char info[64];
            snprintf(info, sizeof info, "BOARD gps=%s utc=%s",
                     onboard ? states[location()] : "off", onboard && receiver_utc(&fix) ? "paired" : "none");
            line(info);
        } else if (!strcmp(op, "radio") && board && !asleep) {
            char info[48];
            snprintf(info, sizeof info, "BOARD radio=%s", board->probe());
            line(info);
        } else if (!port && (!strcmp(op, "gps on") || !strcmp(op, "gps 9600")) &&
                   start_receiver(op[4] == '9' ? 9600 : 38400)) line("BOARD OK");
        else if (!port && !strcmp(op, "gps off") && onboard) { stop_receiver(); line("BOARD OK"); }
        else line("BOARD ERROR");
        return true;
    }
    bool sim = !strncmp(command, "debug ", 6);
    if (!sim && strncmp(command, "bridge ", 7)) return false;
    const char *args = command + (sim ? 6 : 7);
    char reply[128];
    bool ok = false;
    if (!strcmp(args, "off")) {
        if ((!port && !onboard) || (port && (port == 1) == sim)) { select_port(0); ok = true; }
    } else if (sim && !strcmp(args, "on") && port <= 1 && !onboard) {
        if (!port) select_port(1);
        ok = true;
    } else if (!sim && !port && !onboard && (!strcmp(args, "2") || !strcmp(args, "3"))) {
        select_port((unsigned)(args[0] - '0'));
        ok = true;
    } else if (sim && !strcmp(args, "status")) {
        snprintf(reply, sizeof reply, "DEBUG source=%s gps=%d radio=%s",
                 !port ? "off" : port == 1 ? "sim" : "companion", location(),
                 !(device_enabled() & FEATURE_LORA) ? "off" : port == 1 ? "virtual" : "serial");
        line(reply);
        return true;
    } else if (port && (port == 1) == sim) {
        if (sim && !blocked && !strncmp(args, "nmea ", 5)) {
            if (!replay) receiver_lost(&fix);
            replay = true;
            device_gnss(true);
            for (const char *p = args+5; *p; ++p) receiver_byte(&fix, (uint8_t)*p, now());
            ok = receiver_byte(&fix, '\n', now());
            goto done;
        }
        if (onboard && (!strcmp(args, "poll") || !strcmp(args, "fix"))) heartbeat = now();
        unsigned network = port;
        if (sim) {
            if ((args[0] != '2' && args[0] != '3') || args[1] != ' ') goto done;
            network = (unsigned)(args[0] - '0');
            args += 2;
        }
        Radio *r = &radios[network-2];
        expire(r);
        if (!sim && (!strcmp(args, "onboard") || !strcmp(args, "onboard 9600")))
            ok = start_receiver(args[7] ? 9600 : 38400);
        else if (!sim && onboard && !strcmp(args, "fix")) {
            if (location() != 2 || !*fix.gga) line("BRIDGE EMPTY");
            else {
                snprintf(reply, sizeof reply, "BRIDGE FIX %s", fix.gga);
                line(reply);
            }
            return true;
        } else if (!sim && !onboard && !strncmp(args, "gps ", 4)) {
            device_gnss(true);
            const char *s = args+4;
            if (!strncmp(s, "$GPGGA,", 7) || !strncmp(s, "$GNGGA,", 7)) ok = receiver_sentence(&fix, s, now());
            if (!ok) receiver_lost(&fix);
        } else if (!sim && !onboard && !strcmp(args, "lost")) {
            receiver_lost(&fix);
            device_gnss(true);
            ok = true;
        }
        else if (r->status == 4 && r->picked && !strcmp(args, "fail")) { r->picked = false; ok = true; }
        else if (!(device_enabled() & FEATURE_LORA)) goto done;
        else if (!sim && !strcmp(args, "check")) ok = r->picked && r->status == 1;
        else if (!strncmp(args, "rx ", 3)) ok = receive(r, args+3);
        else if (!strcmp(args, "poll")) {
            if (r->status != 1 || r->picked) line(sim ? "DEBUG EMPTY" : "BRIDGE EMPTY");
            else {
                r->picked = true;
                strcpy(reply, sim ? "DEBUG TX " : "BRIDGE TX ");
                size_t at = strlen(reply);
                for (const char *c = r->output; *c; ++c, at += 2) snprintf(reply + at, 3, "%02x", (unsigned char)*c);
                line(reply);
                memset(r->output, 0, sizeof r->output);
            }
            return true;
        } else if (r->status == 1 && r->picked && (!strcmp(args, sim ? "ack" : "sent") || !strcmp(args, "fail"))) {
            r->picked = false;
            r->lat = r->lon = 0;
            r->status = !strcmp(args, "fail") ? 4 : sim ? 3 : 2;
            ok = true;
        }
    }
done:
    if (!onboard) peripherals_poll();
    line(sim ? (ok ? "DEBUG OK" : "DEBUG ERROR") : (ok ? "BRIDGE OK" : "BRIDGE ERROR"));
    return true;
}
