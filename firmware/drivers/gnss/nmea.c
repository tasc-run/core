// SPDX-License-Identifier: MPL-2.0
#include "nmea.h"
#include "../../main/core.h"
#include <string.h>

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

void receiver_lost(Receiver *r)
{
    memset(r, 0, sizeof *r);
    r->status = 1;
}

void receiver_expire(Receiver *r, uint32_t tick)
{
    if (r->status == 2 && tick - r->stamp >= GNSS_TTL) {
        unsigned second = r->seconds;
        receiver_lost(r);
        r->seconds = second;
        r->status = 3;
    }
    if (r->minute && tick - r->rmc_stamp >= GNSS_TTL) r->minute = 0;
}

static unsigned pair(const char *s) { return (unsigned)((s[0]-'0') * 10 + s[1]-'0'); }

static bool parse(Receiver *r, const char *s, bool gga, uint32_t tick)
{
    size_t n = strlen(s);
    if (n > NMEA_MAX || n < 20 || s[n-3] != '*' || hex(s[n-2]) < 0 || hex(s[n-1]) < 0) return false;
    int sum = 0;
    for (size_t i = 1; i < n-3; i++) {
        if (s[i] < ' ' || s[i] > '~' || s[i] == '$' || s[i] == '*') return false;
        sum ^= s[i];
    }
    if (sum != hex(s[n-2]) * 16 + hex(s[n-1])) return false;
    char data[NMEA_MAX+1], *f[15] = {data};
    memcpy(data, s, n-3);
    data[n-3] = 0;
    unsigned count = 1;
    for (char *p = data; *p; ++p) {
        if (*p != ',') continue;
        if (count == 15) return false;
        *p = 0;
        f[count++] = p+1;
    }
    if (gga ? count != 15 : (count < 12 || count > 14)) return false;
    const char *t = f[1];
    size_t len = strlen(t);
    if (strspn(t, "0123456789") != 6 ||
        (len != 6 && (len < 8 || len > 10 || t[6] != '.' || strspn(t+7, "0123456789") != len-7)) ||
        pair(t) >= 24 || pair(t+2) >= 60 || pair(t+4) >= 60) return false;
    unsigned seconds = pair(t)*3600 + pair(t+2)*60 + pair(t+4);
    unsigned i = gga ? 2 : 3;
    int32_t lat, lon;
    if (!coordinate(f[i], f[i+1], true, &lat) || !coordinate(f[i+2], f[i+3], false, &lon)) return false;
    if (gga) {
        if (strcmp(f[6], "1") && strcmp(f[6], "2")) return false;
        // A frozen sentence is not a new fix.
        if (r->status == 3 && seconds == r->seconds) return true;
        if (r->status != 2 || seconds != r->seconds) r->stamp = tick;
        r->seconds = seconds;
        r->lat = lat;
        r->lon = lon;
        r->status = 2;
        memcpy(r->gga, s, n+1);
    } else {
        const char *date = f[9];
        if (strcmp(f[2], "A") || strlen(date) != 6 || strspn(date, "0123456789") != 6 ||
            (count >= 13 && strcmp(f[12], "A") && strcmp(f[12], "D"))) return false;
        const uint8_t stamp[] = {'2','0',date[4],date[5],'-',date[2],date[3],'-',date[0],date[1],
                                 ' ',t[0],t[1],':',t[2],t[3]};
        uint32_t minute = tasc_minute(stamp);
        if (!minute) return false;
        if (!r->minute || r->rmc_seconds != seconds) r->rmc_stamp = tick;
        r->minute = minute;
        r->rmc_seconds = seconds;
        r->rmc_lat = lat;
        r->rmc_lon = lon;
    }
    return true;
}

uint32_t receiver_utc(const Receiver *r)
{
    return r->status == 2 && r->seconds == r->rmc_seconds &&
        r->lat == r->rmc_lat && r->lon == r->rmc_lon ? r->minute : 0;
}

bool receiver_sentence(Receiver *r, const char *line, uint32_t tick)
{
    bool gga = !strncmp(line, "$GPGGA,", 7) || !strncmp(line, "$GNGGA,", 7);
    if (!gga && strncmp(line, "$GPRMC,", 7) && strncmp(line, "$GNRMC,", 7)) return false;
    if (parse(r, line, gga, tick)) {
        receiver_expire(r, tick);
        return r->status != 3 || !gga;
    }
    receiver_lost(r);
    return false;
}

bool receiver_byte(Receiver *r, uint8_t byte, uint32_t tick)
{
    if (byte == '$') r->used = 0;
    else if (!r->used) return false;
    if (byte == '\n' || byte == '\r') {
        r->frame[r->used] = 0;
        r->used = 0;
        return receiver_sentence(r, r->frame, tick);
    }
    if (byte < 32 || byte > 126 || r->used == NMEA_MAX) {
        receiver_lost(r);
        return false;
    }
    r->frame[r->used++] = (char)byte;
    return false;
}
