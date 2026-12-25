// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include "../drivers/gnss/nmea.h"

typedef struct {
    bool (*start)(unsigned baud);
    void (*stop)(void);
    bool (*read)(Receiver *receiver, uint32_t tick);
    const char *(*probe)(void);
} BoardSensors;

void peripherals_attach(const BoardSensors *sensors);
void peripherals_power(uint32_t power);
bool peripherals_active(void);
bool peripherals_exclusive(void);
const Receiver *peripherals_receiver(void);

enum { RADIO_TEXT = 48 };
typedef struct {
    uint8_t network, length;
    bool send, committed, location_message;
    char text[RADIO_TEXT + 1];
} DeviceEvent;

void peripherals_poll(void);
void peripherals_reset(uint32_t (*millis)(void));
void peripherals_sample(bool present, int32_t lat, int32_t lon);
bool peripherals_command(const char *command, void (*line)(const char *));
int32_t peripherals_call(DeviceEvent *event, uint32_t declared, int service, int field, int value);
void peripherals_commit(DeviceEvent *event, bool ok);
