// SPDX-License-Identifier: MPL-2.0
#include "sx1262.h"

const char *radio_status_name(RadioStatus status)
{
    switch (status) {
    case RADIO_READY: return "ready";
    case RADIO_UNMOUNTED: return "unmounted";
    case RADIO_BUSY: return "busy";
    case RADIO_IO: return "io";
    case RADIO_INVALID: return "invalid";
    case RADIO_CLEANUP: return "cleanup";
    }
    return "invalid";
}

RadioStatus sx1262_probe(const RadioBus *bus, bool mounted)
{
    if (!mounted) return RADIO_UNMOUNTED;
    RadioStatus status = RADIO_IO;
    if (bus->attach()) {
        // Semtech sx126x_get_status: one opcode followed by one dummy byte.
        const uint8_t tx[2] = {0xc0, 0x00};
        uint8_t rx[2] = {0};
        if (bus->busy()) status = RADIO_BUSY;
        else if (bus->exchange(tx, rx)) {
            // Bits 6:4 encode the mode. Command status 3:1 describes the
            // preceding command, which may not exist immediately after power-up.
            unsigned mode = (rx[1] >> 4) & 7;
            unsigned command = (rx[1] >> 1) & 7;
            bool error = command >= 3 && command <= 5;
            status = !(rx[1] & 0x81) && mode >= 2 && mode <= 6 && !error && command != 7
                     ? RADIO_READY : RADIO_INVALID;
        }
    }
    return bus->release() ? status : RADIO_CLEANUP;
}
