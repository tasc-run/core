// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdint.h>
#include "freertos/FreeRTOS.h"
#include "sdkconfig.h"

// UART0 is wired to the GNSS receiver on both T-Deck Pro revisions. Never
// accept shell commands or provisioning material from it on physical builds.
#if TASC_BOARD_REV && !defined(TASC_UART_FIXTURE)
#if !CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG || !CONFIG_ESP_CONSOLE_SECONDARY_NONE
#error "T-Deck Pro requires USB Serial/JTAG as its only console. Use a fresh build directory."
#endif
#include "driver/usb_serial_jtag.h"
#include "driver/usb_serial_jtag_vfs.h"

static inline void console_init(void)
{
    usb_serial_jtag_driver_config_t config = { .rx_buffer_size = 2048, .tx_buffer_size = 2048 };
    ESP_ERROR_CHECK(usb_serial_jtag_driver_install(&config));
    usb_serial_jtag_vfs_use_driver();
}

static inline int console_read(uint8_t *byte, TickType_t wait)
{
    return usb_serial_jtag_read_bytes(byte, 1, wait);
}
#else
#if !CONFIG_ESP_CONSOLE_UART_DEFAULT
#error "QEMU requires UART0. Use a fresh build directory."
#endif
#include "driver/uart.h"

static inline void console_init(void)
{
    ESP_ERROR_CHECK(uart_driver_install(UART_NUM_0, 2048, 0, 0, NULL, 0));
}

static inline int console_read(uint8_t *byte, TickType_t wait)
{
    return uart_read_bytes(UART_NUM_0, byte, 1, wait);
}
#endif
