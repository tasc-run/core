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
static struct {
    int32_t lat, lon;
    uint32_t stamp;
    unsigned status;
} fix;
static unsigned port; // 0 off, 1 virtual, 2 Meshtastic, 3 MeshCore

static uint32_t now(void) { return ticks ? ticks() : 0; }

void peripherals_reset(uint32_t (*millis)(void))
{
    ticks = millis;
    port = 0;
    memset(&fix, 0, sizeof fix);
    memset(radios, 0, sizeof radios);
    device_disable(FEATURE_LORA);
}

static void select_port(unsigned next)
{
    if (port >= 2 || next >= 2) {
        memset(&fix, 0, sizeof fix);
        device_gnss(false);
    }
    memset(radios, 0, sizeof radios);
    port = next;
    device_radio(port != 0);
}

void peripherals_sample(bool present, int32_t lat, int32_t lon)
{
    if (port >= 2) return;
    fix.status = present ? 2 : 0;
    fix.lat = present ? lat : 0;
    fix.lon = present ? lon : 0;
    fix.stamp = now();
}

static int location(void)
{
    if (!port) return 0;
    if (fix.status == 2 && now() - fix.stamp >= 30000) fix.status = 3;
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

// Parse ddmm.mmmmmmm or dddmm.mmmmmmm without locale or float rounding.
static bool coordinate(const char *s, const char *hemi, bool lat, int32_t *out)
{
    unsigned width = lat ? 2 : 3, degrees = 0, minutes = 0, scale = 1;
    size_t size = strlen(s);
    if (size < width + 4 || size > width + 10 || s[width + 2] != '.' ||
        strlen(hemi) != 1 || !strchr(lat ? "NS" : "EW", *hemi)) return false;
    for (unsigned i = 0; i < size; i++) {
        if (i == width + 2) continue;
        if (s[i] < '0' || s[i] > '9') return false;
        if (i < width) degrees = degrees * 10 + s[i] - '0';
        else {
            minutes = minutes * 10 + s[i] - '0';
            if (i > width + 2) scale *= 10;
        }
    }
    unsigned max = lat ? 90 : 180;
    if (minutes >= 60 * scale || degrees > max || (degrees == max && minutes)) return false;
    int32_t result = (int32_t)(degrees * 1000000 + ((int64_t)minutes * 1000000 + 30 * scale) / (60 * scale));
    *out = *hemi == 'S' || *hemi == 'W' ? -result : result;
    return true;
}

static bool gga(const char *s)
{
    fix.status = 1;
    fix.lat = fix.lon = 0;
    device_gnss(true);
    size_t n = strlen(s);
    if (n > 82 || n < 20 || (strncmp(s, "$GPGGA,", 7) && strncmp(s, "$GNGGA,", 7)) ||
        s[n-3] != '*' || hex(s[n-2]) < 0 || hex(s[n-1]) < 0) return false;
    int sum = 0;
    for (size_t i = 1; i < n-3; i++) sum ^= s[i];
    if (sum != hex(s[n-2]) * 16 + hex(s[n-1])) return false;
    char data[83], *f[7];
    memcpy(data, s, n+1);
    f[0] = data;
    for (unsigned i = 0; i < 7; i++) {
        char *end = strchr(f[i], ',');
        if (!end) return false;
        *end = 0;
        if (i < 6) f[i+1] = end+1;
    }
    if (strlen(f[1]) < 6 || strspn(f[1], "0123456789") != 6 ||
        (strcmp(f[6], "1") && strcmp(f[6], "2")) ||
        !coordinate(f[2], f[3], true, &fix.lat) || !coordinate(f[4], f[5], false, &fix.lon)) return false;
    fix.stamp = now();
    fix.status = 2;
    return true;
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
    bool sim = !strncmp(command, "debug ", 6);
    if (!sim && strncmp(command, "bridge ", 7)) return false;
    const char *args = command + (sim ? 6 : 7);
    char reply[128];
    bool ok = false;
    if (!strcmp(args, "off")) {
        if (!port || (port == 1) == sim) { select_port(0); ok = true; }
    } else if (sim && !strcmp(args, "on") && port <= 1) {
        if (!port) select_port(1);
        ok = true;
    } else if (!sim && !port && (!strcmp(args, "2") || !strcmp(args, "3"))) {
        select_port((unsigned)(args[0] - '0'));
        ok = true;
    } else if (sim && !strcmp(args, "status")) {
        snprintf(reply, sizeof reply, "DEBUG source=%s gps=%d radio=%s",
                 !port ? "off" : port == 1 ? "sim" : "companion", location(),
                 !(device_enabled() & FEATURE_LORA) ? "off" : port == 1 ? "virtual" : "serial");
        line(reply);
        return true;
    } else if (port && (port == 1) == sim) {
        unsigned network = port;
        if (sim) {
            if ((args[0] != '2' && args[0] != '3') || args[1] != ' ') goto done;
            network = (unsigned)(args[0] - '0');
            args += 2;
        }
        Radio *r = &radios[network-2];
        expire(r);
        if (!sim && !strncmp(args, "gps ", 4)) ok = gga(args+4);
        else if (!sim && !strcmp(args, "lost")) {
            memset(&fix, 0, sizeof fix);
            fix.status = 1;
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
    peripherals_poll();
    line(sim ? (ok ? "DEBUG OK" : "DEBUG ERROR") : (ok ? "BRIDGE OK" : "BRIDGE ERROR"));
    return true;
}
