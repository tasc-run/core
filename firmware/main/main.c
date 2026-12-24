// SPDX-License-Identifier: MPL-2.0
#include "shell.h"

#include <stdio.h>
#include "driver/uart.h"
#include "esp_app_desc.h"
#include "esp_system.h"
#include "freertos/FreeRTOS.h"
#include "nvs_flash.h"

static bool init_storage(void)
{
    // Do not erase or reformat storage to recover from an initialization failure.
    esp_err_t result = nvs_flash_init();
    if (result != ESP_OK) {
        printf("NVS error: %s\n", esp_err_to_name(result));
    }
    return result == ESP_OK;
}

static void console_line(const char *text)
{
    puts(text);
}

void app_main(void)
{
    setvbuf(stdout, NULL, _IONBF, 0);
    const esp_app_desc_t *app = esp_app_get_description();
    const uint8_t *hash = app->app_elf_sha256;
    printf("Build: %02x%02x%02x%02x\n", hash[0], hash[1], hash[2], hash[3]);
    const Platform platform = {
        .target = CONFIG_IDF_TARGET,
        .version = app->version,
        .free_heap = esp_get_free_heap_size,
        .init_storage = init_storage,
        .line = console_line,
    };
    ESP_ERROR_CHECK(uart_driver_install(UART_NUM_0, 512, 0, 0, NULL, 0));
    Shell shell;
    shell_boot(&shell, &platform);
    for (;;) {
        unsigned char byte;
        if (uart_read_bytes(UART_NUM_0, &byte, 1, portMAX_DELAY) == 1 &&
            shell_receive(&shell, byte)) {
            esp_restart();
        }
    }
}
