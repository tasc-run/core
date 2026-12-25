// SPDX-License-Identifier: MPL-2.0
#include "capabilities.h"
#include "peripherals.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

static uint32_t tick;
static uint32_t clock_ms(void) { return tick; }
static char result[128];
static void capture(const char *text)
{
    assert(strlen(text) < sizeof result);
    strcpy(result, text);
}
static void expect(const char *command, const char *reply)
{
    result[0] = 0;
    assert(peripherals_command(command, capture));
    assert(!strcmp(result, reply));
}
static int read_fix(int field)
{
    DeviceEvent event = {0};
    return peripherals_call(&event, FEATURE_GNSS, 1, field, 0);
}
static void send_one(bool ok)
{
    DeviceEvent e = {0};
    assert(!peripherals_call(&e, FEATURE_LORA, 2, 32, 'A'));
    e.send = true;
    assert(!peripherals_call(&e, FEATURE_GNSS, 2, 32, 'A'));
    assert(peripherals_call(&e, FEATURE_LORA, 2, 32, 'A') == 1);
    assert(!peripherals_call(&e, FEATURE_LORA, 3, 32, 'B'));
    assert(peripherals_call(&e, FEATURE_LORA, 2, 33, 2) < 0);
    assert(peripherals_call(&e, FEATURE_LORA, 2, 33, 1) == 1);
    assert(!peripherals_call(&e, FEATURE_LORA, 2, 33, 1));
    peripherals_commit(&e, ok);
    assert(!e.text[0]);
}
int main(void)
{
    device_configure(FEATURE_GNSS, FEATURE_ALL);
    peripherals_reset(clock_ms);
    peripherals_sample(true, 41902800, 12496400);
    assert(read_fix(0) == 0 && read_fix(1) == INT32_MIN);
    expect("debug on", "DEBUG OK");
    expect("debug status", "DEBUG source=sim gps=2 radio=virtual");
    expect("bridge 2", "BRIDGE ERROR");
    assert(read_fix(1) == 41902800 && read_fix(3) == 1);
    device_power(POWER_SENSORS_BLOCKED);
    assert(read_fix(0) == 4 && read_fix(2) == INT32_MIN);
    device_power(0);
    tick = 30000;
    assert(read_fix(0) == 3 && read_fix(1) == INT32_MIN);
    send_one(false);
    expect("debug 2 poll", "DEBUG EMPTY");
    send_one(true);
    expect("debug 2 poll", "DEBUG TX 41");
    expect("debug 2 poll", "DEBUG EMPTY");
    expect("debug 2 ack", "DEBUG OK");
    expect("debug 2 ack", "DEBUG ERROR");
    expect("debug 3 rx 616263", "DEBUG OK");
    expect("debug 3 rx 0a", "DEBUG ERROR");
    expect("debug 3 rx 5", "DEBUG ERROR");
    DeviceEvent e = {0};
    assert(peripherals_call(&e, FEATURE_LORA, 3, 1, 0) == 'a');
    assert(peripherals_call(&e, FEATURE_LORA, 2, 1, 0) == 0);
    expect("debug off", "DEBUG OK");
    assert(!peripherals_call(&e, FEATURE_LORA, 3, 1, 0));
    expect("bridge 2", "BRIDGE OK");
    assert(read_fix(1) == INT32_MIN);
    expect("debug on", "DEBUG ERROR");
    expect("bridge gps $GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47", "BRIDGE OK");
    assert(read_fix(0) == 2 && read_fix(3) == 2);
    assert(read_fix(1) == 48117300 && read_fix(2) == 11516667);
    peripherals_sample(true, 0, 0);
    assert(read_fix(1) == 48117300);
    expect("bridge gps $GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*00", "BRIDGE ERROR");
    assert(read_fix(0) == 1 && read_fix(2) == INT32_MIN);
    send_one(true);
    expect("bridge check", "BRIDGE ERROR");
    expect("bridge poll", "BRIDGE TX 41");
    expect("bridge check", "BRIDGE OK");
    tick += 30000;
    expect("bridge check", "BRIDGE ERROR");
    expect("bridge sent", "BRIDGE ERROR");
    expect("bridge off", "BRIDGE OK");
    assert(!read_fix(0) && !(device_enabled() & FEATURE_LORA));
    puts("PASS peripheral capability gates, GNSS, simulation, bridge and timeout");
    return 0;
}
