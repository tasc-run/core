// SPDX-License-Identifier: MPL-2.0
#include "../drivers/radio/sx1262.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

static struct {
    bool attach_error, busy, transfer_error, release_error;
    uint8_t response;
    char trace[8];
    unsigned used;
} mock;

static void record(char event)
{
    assert(mock.used < sizeof mock.trace - 1);
    mock.trace[mock.used++] = event;
}

static bool attach(void) { record('A'); return !mock.attach_error; }
static bool busy(void) { record('B'); return mock.busy; }
static bool release(void) { record('R'); return !mock.release_error; }

static bool exchange(const uint8_t tx[2], uint8_t rx[2])
{
    record('X');
    assert(tx[0] == 0xc0 && tx[1] == 0);
    rx[0] = 0xff; // Ignore the response during the opcode.
    rx[1] = mock.response;
    return !mock.transfer_error;
}

static void check(bool mounted, RadioStatus expected, const char *name, const char *trace)
{
    static const RadioBus bus = {attach, busy, exchange, release};
    RadioStatus status = sx1262_probe(&bus, mounted);
    assert(status == expected && strcmp(radio_status_name(status), name) == 0);
    assert(strcmp(mock.trace, trace) == 0);
    memset(&mock, 0, sizeof mock);
}

int main(void)
{
    check(false, RADIO_UNMOUNTED, "unmounted", "");
    mock.attach_error = true;
    check(true, RADIO_IO, "io", "AR");
    mock.busy = true;
    check(true, RADIO_BUSY, "busy", "ABR");
    mock.transfer_error = true;
    mock.response = 0x24;
    check(true, RADIO_IO, "io", "ABXR");
    mock.release_error = true;
    mock.response = 0x24;
    check(true, RADIO_CLEANUP, "cleanup", "ABXR");
    mock.release_error = mock.attach_error = true;
    check(true, RADIO_CLEANUP, "cleanup", "AR");
    const uint8_t invalid[] = {0, 0xff, 0x14, 0x74, 0xa4, 0x25, 0x26, 0x28, 0x2a, 0x2e};
    for (unsigned i = 0; i < sizeof invalid; ++i) {
        mock.response = invalid[i];
        check(true, RADIO_INVALID, "invalid", "ABXR");
    }
    const uint8_t valid[] = {0x20, 0x24, 0x34, 0x44, 0x54, 0x6c};
    for (unsigned i = 0; i < sizeof valid; ++i) {
        mock.response = valid[i];
        check(true, RADIO_READY, "ready", "ABXR");
    }
    puts("SX1262 passive probe and cleanup passed");
    return 0;
}
