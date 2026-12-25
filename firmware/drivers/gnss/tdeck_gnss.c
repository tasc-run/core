// SPDX-License-Identifier: MPL-2.0
#include "tdeck_gnss.h"
#include "../radio/sx1262.h"
#include "../../main/media_volume.h"
#include "driver/gpio.h"
#include "driver/uart.h"
#include "freertos/queue.h"

#if (TASC_BOARD_REV != 1 && TASC_BOARD_REV != 2) || !CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG
#error "Only reviewed T-Deck Pro boards with a USB console can use this driver"
#endif

// Both PCBs connect the receiver to UART0's usual pins. UART1 receives
// exclusively on 44. Never drive the receiver's RX, even during power down.
enum { ENABLE = 39, RX = 44, TX_UNUSED = 43, UART = UART_NUM_1, BUFFER = 4096 };
static QueueHandle_t events;
static uint32_t last_read;

static void stop(void)
{
    if (events) {
        uart_driver_delete(UART);
        events = NULL;
    }
    gpio_set_pull_mode(RX, GPIO_FLOATING);
    gpio_set_level(ENABLE, 0);
}

static bool start(unsigned baud)
{
    if (events || uart_is_driver_installed(UART) || (baud != 38400 && baud != 9600)) return false;
    const gpio_config_t inputs = {
        .pin_bit_mask = (1ULL << RX) | (1ULL << TX_UNUSED),
        .mode = GPIO_MODE_INPUT,
    };
    const uart_config_t cfg = {
        .baud_rate = (int)baud, .data_bits = UART_DATA_8_BITS, .parity = UART_PARITY_DISABLE,
        .stop_bits = UART_STOP_BITS_1, .flow_ctrl = UART_HW_FLOWCTRL_DISABLE, .source_clk = UART_SCLK_DEFAULT,
    };
    if (gpio_config(&inputs) != ESP_OK || gpio_set_level(ENABLE, 0) != ESP_OK ||
        gpio_set_direction(ENABLE, GPIO_MODE_OUTPUT) != ESP_OK ||
        uart_param_config(UART, &cfg) != ESP_OK ||
        uart_set_pin(UART, UART_PIN_NO_CHANGE, RX, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE) != ESP_OK ||
        gpio_set_pull_mode(RX, GPIO_FLOATING) != ESP_OK ||
        uart_driver_install(UART, BUFFER, 0, 32, &events, 0) != ESP_OK ||
        gpio_set_level(ENABLE, 1) != ESP_OK) {
        stop();
        return false;
    }
    last_read = 0;
    return true;
}

static bool pump(Receiver *r, uint32_t tick)
{
    // Drop a backlog instead of dating old samples at the time of the read.
    bool discard = last_read && tick - last_read > 1000;
    last_read = tick;
    uart_event_t event;
    while (xQueueReceive(events, &event, 0) == pdTRUE) {
        if (event.type != UART_DATA) discard = true;
    }
    size_t pending;
    if (uart_get_buffered_data_len(UART, &pending) != ESP_OK) return false;
    if (discard || pending > BUFFER / 2) {
        receiver_lost(r);
        return uart_flush_input(UART) == ESP_OK;
    }
    uint8_t bytes[128];
    while (pending) {
        unsigned chunk = pending > sizeof bytes ? sizeof bytes : pending;
        int n = uart_read_bytes(UART, bytes, chunk, 0);
        if (n <= 0) return false;
        for (int i = 0; i < n; ++i) receiver_byte(r, bytes[i], tick);
        pending -= n;
    }
    return true;
}

static const char *probe(void)
{
    return volume_active() ? radio_status_name(tdeck_radio_probe()) : "unmounted";
}

const BoardSensors tdeck_sensors = { start, stop, pump, probe };
