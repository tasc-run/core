// SPDX-License-Identifier: MPL-2.0
#include "shell.h"
#include "notes_vm.h"

#include <stdio.h>
#include <string.h>
#include "driver/uart.h"
#include "esp_app_desc.h"
#include "esp_system.h"
#include "freertos/FreeRTOS.h"
#include "nvs.h"
#include "nvs_flash.h"

static bool load_note(char *text);
static bool save_note(const char *text);

static bool init_storage(void)
{
    // Do not erase or reformat storage to recover from an initialization failure.
    esp_err_t result = nvs_flash_init();
    if (result != ESP_OK) {
        printf("NVS error: %s\n", esp_err_to_name(result));
    }
    return result == ESP_OK && notes_start(load_note, save_note);
}

static bool load_note(char *text)
{
    nvs_handle_t handle;
    text[0] = '\0';
    esp_err_t result = nvs_open("notes", NVS_READONLY, &handle);
    if (result == ESP_OK) {
        size_t size = NOTE_BYTES + 1;
        result = nvs_get_str(handle, "text", text, &size);
        nvs_close(handle);
        if (result == ESP_OK) {
            return size > 0 && memchr(text, '\0', size) == text + size - 1;
        }
    }
    // Both the namespace and key may be absent on a fresh device.
    return result == ESP_ERR_NVS_NOT_FOUND;
}

static bool save_note(const char *text)
{
    nvs_handle_t handle;
    if (nvs_open("notes", NVS_READWRITE, &handle) != ESP_OK) return false;
    esp_err_t result;
    if (*text) {
        result = nvs_set_str(handle, "text", text);
    } else {
        result = nvs_erase_key(handle, "text");
        if (result == ESP_ERR_NVS_NOT_FOUND) result = ESP_OK;
    }
    if (result == ESP_OK) result = nvs_commit(handle);
    nvs_close(handle);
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
    const uint32_t core = tasc_identity();
    ESP_ERROR_CHECK(core == TASC_EXPECTED_CORE ? ESP_OK : ESP_ERR_INVALID_STATE);
    printf("Core: %s\n", core == CORE_RUST ? "rust" : "tinygo");
    const Platform platform = {
        .target = CONFIG_IDF_TARGET,
        .version = app->version,
        .free_heap = esp_get_free_heap_size,
        .init_storage = init_storage,
        .line = console_line,
        .load_note = notes_load,
        .save_note = notes_save,
        .app = notes_app,
    };
    ESP_ERROR_CHECK(uart_driver_install(UART_NUM_0, 2048, 0, 0, NULL, 0));
    static Shell shell;
    shell_boot(&shell, &platform);
    for (;;) {
        unsigned char byte;
        if (uart_read_bytes(UART_NUM_0, &byte, 1, portMAX_DELAY) == 1 &&
            shell_receive(&shell, byte)) {
            esp_restart();
        }
    }
}
