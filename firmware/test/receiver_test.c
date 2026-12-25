// SPDX-License-Identifier: MPL-2.0
#include "capabilities.h"
#include "peripherals.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

static const char gga[] = "$GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47";
static uint32_t tick;
static unsigned speed, stops, probes;
static bool failed;
static const char *pending;
static uint32_t clock_ms(void) { return tick; }

static bool feed(Receiver *r, const char *body)
{
    char sentence[128];
    unsigned sum = 0;
    for (const char *p = body; *p; ++p) sum ^= (unsigned char)*p;
    int length = snprintf(sentence, sizeof sentence, "$%s*%02X", body, sum);
    assert(length > 0 && length < (int)sizeof sentence);
    for (int i = 0; i < length; ++i) assert(!receiver_byte(r, sentence[i], tick));
    return receiver_byte(r, '\r', tick);
}

static void stream(void)
{
    Receiver r = {0};
    tick = UINT32_MAX-2000;
    assert(feed(&r, "GNRMC,123519.00,A,4807.038,N,01131.000,E,0.0,0.0,290224,,,A"));
    assert(receiver_utc(&r) == 0);
    assert(receiver_sentence(&r, gga, tick));
    assert(receiver_utc(&r) == tasc_minute((const uint8_t *)"2024-02-29 12:35"));
    assert(!feed(&r, "GNRMC,123519,A,4807.038,N,01131.000,E,0,0,290225,,,A"));
    assert(r.status == 1 && !r.lat && !r.lon && !r.gga[0]);
    assert(!feed(&r, "GNRMC,123519,V,4807.038,N,01131.000,E,0,0,261226,,,A"));
    assert(!feed(&r, "GPRMC,123519,A,4807.038,N,01131.000,E,0,0,261226,,,S"));
    assert(!feed(&r, "GNGGA,240001,4807.038,N,01131.000,E,1,08,1,1,M,1,M,,"));
    assert(!feed(&r, "GNGGA,235960,4807.038,N,01131.000,E,1,08,1,1,M,1,M,,"));
    assert(!feed(&r, "GNGGA,000000.,4807.038,N,01131.000,E,1,08,1,1,M,1,M,,"));
    assert(!feed(&r, "GPGGA,123519,9000.001,N,01131.000,E,1,08,1,1,M,1,M,,"));
    assert(!feed(&r, "GPGGA,123519,4860.001,N,01131.000,E,1,08,1,1,M,1,M,,"));
    assert(!feed(&r, "GPGGA,123519,4807.038,N,01131.000,E,6,08,1,1,M,1,M,,"));
    assert(!feed(&r, "GPGGA,123519,4807.038,N,01131.000,E,1,"));
    assert(receiver_sentence(&r, gga, tick));
    assert(feed(&r, "GNRMC,123519,A,4807.039,N,01131.000,E,0,0,261226,,,A"));
    assert(!receiver_utc(&r));
    tick += GNSS_TTL-1;
    assert(receiver_sentence(&r, gga, tick) && r.status == 2);
    ++tick;
    assert(!receiver_sentence(&r, gga, tick) && r.status == 3 && !r.gga[0]);
    assert(!receiver_sentence(&r, gga, tick) && r.status == 3);
    assert(feed(&r, "GNGGA,123520.000,0000.0000300,S,00100.000,W,2,08,1,1,M,1,M,,"));
    assert(r.lat == -1 && r.lon == -1000000 && r.status == 2);
    assert(!feed(&r, "GPGSV,1,1,0") && r.status == 2);
    receiver_byte(&r, '$', tick);
    for (unsigned i = 0; i < 128; ++i) receiver_byte(&r, 'X', tick);
    assert(r.status == 1);
    assert(feed(&r, "GNGGA,123521,9000.000,N,18000.000,E,1,08,1,1,M,1,M,,"));
    assert(r.lat == 90000000 && r.lon == 180000000);
}

static bool start(unsigned baud) { speed = baud; return !failed; }
static void stop(void) { ++stops; }
static const char *probe(void) { ++probes; return "ready"; }
static bool pump(Receiver *r, uint32_t t)
{
    if (pending) {
        while (*pending) receiver_byte(r, *pending++, t);
        receiver_byte(r, '\n', t);
        pending = NULL;
    }
    return !failed;
}

static const char *expected;
static void capture(const char *text)
{
    assert(expected && !strcmp(text, expected));
    expected = NULL;
}
static void expect(const char *command, const char *reply)
{
    expected = reply;
    assert(peripherals_command(command, capture) && !expected);
}
static int32_t gps(int field) { return peripherals_call(NULL, FEATURE_GNSS, 1, field, 0); }

int main(void)
{
    stream();
    device_configure(0, FEATURE_ALL);
    peripherals_reset(clock_ms);
    const BoardSensors sensors = {start, stop, pump, probe};
    expect("board gps on", "BOARD ERROR");
    peripherals_attach(&sensors);
    expect("board radio", "BOARD radio=ready");
    assert(probes == 1 && !(device_enabled() & FEATURE_LORA));
    failed = true;
    expect("board gps on", "BOARD ERROR");
    assert(!gps(0));
    failed = false;
    expect("board gps on", "BOARD OK");
    assert(speed == 38400 && gps(0) == 1 && gps(3) == 2);
    expect("debug on", "DEBUG ERROR");
    expect("bridge 3", "BRIDGE ERROR");
    pending = gga;
    peripherals_poll();
    expect("board status", "BOARD gps=fresh utc=none");
    assert(gps(1) == 48117300 && gps(2) == 11516667);
    assert(peripherals_call(NULL, 0, 1, 1, 0) == INT32_MIN);
    assert(!(device_enabled() & FEATURE_LORA));
    peripherals_power(POWER_SENSORS_BLOCKED);
    assert(stops == 1 && !gps(0));
    expect("board gps on", "BOARD ERROR");
    peripherals_power(POWER_SLEEPING);
    expect("board radio", "BOARD ERROR");
    peripherals_power(0);
    assert(!gps(0) && probes == 1);
    expect("bridge 2", "BRIDGE OK");
    expect("bridge onboard 9600", "BRIDGE OK");
    assert(speed == 9600);
    expect("bridge fix", "BRIDGE EMPTY");
    expect("bridge gps $GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47", "BRIDGE ERROR");
    expect("debug nmea fake", "DEBUG ERROR");
    pending = gga;
    peripherals_poll();
    expect("bridge fix", "BRIDGE FIX $GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47");
    DeviceEvent event = {.send = true};
    const char message[] = "SOS 48.117300 11.516667";
    for (unsigned i = 0; i < sizeof message - 1; ++i)
        assert(peripherals_call(&event, FEATURE_GNSS | FEATURE_LORA, 2, 32, message[i]) == 1);
    assert(peripherals_call(&event, FEATURE_GNSS | FEATURE_LORA, 2, 33, sizeof message-1) == 1);
    peripherals_commit(&event, true);
    expect("bridge poll", "BRIDGE TX 534f532034382e3131373330302031312e353136363637");
    pending = "$GPGGA,invalid*00";
    expect("bridge check", "BRIDGE ERROR");
    expect("bridge fail", "BRIDGE OK");
    expect("bridge fix", "BRIDGE EMPTY");
    pending = gga;
    peripherals_poll();
    tick += GNSS_TTL;
    expect("bridge fix", "BRIDGE EMPTY");
    assert(gps(0) == 3 && gps(1) == INT32_MIN);
    expect("bridge off", "BRIDGE OK");
    assert(stops == 2 && !gps(0));
    expect("board gps 9600", "BOARD OK");
    failed = true;
    peripherals_poll();
    assert(stops == 3 && !gps(0));
    failed = false;
    expect("board gps on", "BOARD OK");
    tick += 59000;
    expect("board status", "BOARD gps=searching utc=none");
    tick += 1000;
    peripherals_poll();
    assert(stops == 3 && gps(0) == 1);
    tick += 59000;
    peripherals_poll();
    assert(stops == 4 && !gps(0));
    puts("PASS paired GNSS, fragmented input, expiry, consent boundaries and board failure");
}
