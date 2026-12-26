// SPDX-License-Identifier: MPL-2.0
#include "shell.h"
#include "secure_store.h"
#include "organizer_store.h"
#include "cartridge.h"
#include "app_manager.h"
#include "capabilities.h"

#include <stdio.h>
#include <string.h>
#include "console.h"
#include "peripherals.h"
#if TASC_BOARD_REV && !defined(TASC_UART_FIXTURE)
#include "../drivers/gnss/tdeck_gnss.h"
#endif
#include "esp_app_desc.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "psa/crypto.h"

static uint32_t report_heap(void)
{
    db_report();
    return esp_get_free_heap_size();
}

static uint32_t millis(void) { return (uint32_t)(esp_timer_get_time() / 1000); }
static bool load_note(char *text);
static bool save_note(const char *text);

bool package_matches(const uint8_t *data, size_t size, const uint8_t *pin)
{
    return psa_hash_compare(PSA_ALG_SHA_256, data, size, pin, PACKAGE_DIGEST) == PSA_SUCCESS;
}

// Only the two pinned, built-in packages receive their original access on a
// fresh device. A damaged setting or a different release loses write access.
static uint8_t load_access(const char *id, const uint8_t *pin)
{
    nvs_handle_t handle;
    uint8_t record[PACKAGE_DIGEST + 1];
    size_t size = sizeof record;
    esp_err_t result = nvs_open("app_access", NVS_READONLY, &handle);
    if (result == ESP_OK) {
        result = secure_get_blob(handle, "app_access", id, record, &size);
        nvs_close(handle);
    }
    if (result == ESP_ERR_NVS_NOT_FOUND) return NOTES_ALL;
    if (result != ESP_OK || size != sizeof record || memcmp(record, pin, PACKAGE_DIGEST))
        return NOTES_READ;
    return record[PACKAGE_DIGEST] == NOTES_ALL ? NOTES_ALL : NOTES_READ;
}

static bool save_access(const char *id, const uint8_t *pin, uint8_t grants)
{
    nvs_handle_t handle;
    if (nvs_open("app_access", NVS_READWRITE, &handle) != ESP_OK) return false;
    uint8_t record[PACKAGE_DIGEST + 1], stored[sizeof record];
    memcpy(record, pin, PACKAGE_DIGEST);
    record[PACKAGE_DIGEST] = grants;
    size_t size = sizeof stored;
    bool ok = secure_set_blob(handle, "app_access", id, record, sizeof record) == ESP_OK &&
              nvs_commit(handle) == ESP_OK &&
              secure_get_blob(handle, "app_access", id, stored, &size) == ESP_OK &&
              size == sizeof record && !memcmp(stored, record, size);
    nvs_close(handle);
    return ok;
}

static bool init_storage(char *restored)
{
    // Do not erase or reformat storage to recover from an initialization failure.
    esp_err_t result = nvs_flash_init();
    if (result != ESP_OK) {
        printf("NVS error: %s\n", esp_err_to_name(result));
    }
    static const NotesStorage drivers = {load_note, save_note, load_access, save_access};
    const AppStore *store = result == ESP_OK ? app_store_init() : NULL;
    // Virtual input comes through the UART monitor. No radio or sensor driver
    // has reported readiness. Storage depends on the real init result.
    uint32_t ready = store ? QEMU_READY : QEMU_READY & ~FEATURE_STORAGE;
    if (store && secure_store_enabled()) ready |= FEATURE_STORAGE_PROTECTED;
    device_configure(ready, FEATURE_ALL);
    return store && manager_start(&drivers, store, restored);
}

static bool load_display(DisplayPrefs *prefs)
{
    nvs_handle_t handle;
    esp_err_t result = nvs_open("display", NVS_READONLY, &handle);
    if (result == ESP_ERR_NVS_NOT_FOUND) return true;
    if (result != ESP_OK) return false;
    size_t size = sizeof *prefs;
    result = secure_get_blob(handle, "display", "prefs", prefs, &size);
    nvs_close(handle);
    return result == ESP_ERR_NVS_NOT_FOUND || (result == ESP_OK && size == sizeof *prefs);
}

static bool save_display(const DisplayPrefs *prefs)
{
    nvs_handle_t handle;
    if (nvs_open("display", NVS_READWRITE, &handle) != ESP_OK) return false;
    bool ok = secure_set_blob(handle, "display", "prefs", prefs, sizeof *prefs) == ESP_OK &&
              nvs_commit(handle) == ESP_OK;
    nvs_close(handle);
    return ok;
}

// Separate record keeps older display settings readable after a firmware update.
static bool load_power(uint8_t *prefs)
{
    nvs_handle_t handle;
    esp_err_t result = nvs_open("power", NVS_READONLY, &handle);
    if (result == ESP_ERR_NVS_NOT_FOUND) return true;
    if (result != ESP_OK) return false;
    size_t size = sizeof *prefs;
    result = secure_store_enabled() ? secure_get_blob(handle, "power", "prefs_v1", prefs, &size) :
        nvs_get_u8(handle, "prefs_v1", prefs);
    nvs_close(handle);
    return result == ESP_OK || result == ESP_ERR_NVS_NOT_FOUND;
}

static bool save_power(uint8_t prefs)
{
    nvs_handle_t handle;
    if (nvs_open("power", NVS_READWRITE, &handle) != ESP_OK) return false;
    esp_err_t result = secure_store_enabled() ? secure_set_blob(handle, "power", "prefs_v1", &prefs, sizeof prefs) :
        nvs_set_u8(handle, "prefs_v1", prefs);
    bool ok = result == ESP_OK && nvs_commit(handle) == ESP_OK;
    nvs_close(handle);
    return ok;
}

static bool load_note(char *text)
{
    if (cart_flags() & CART_NOTE) { cart_read_note(text); return true; }
    nvs_handle_t handle;
    text[0] = '\0';
    esp_err_t result = nvs_open("notes", NVS_READONLY, &handle);
    if (result == ESP_OK) {
        size_t size = NOTE_BYTES + 1;
        result = secure_store_enabled() ? secure_get_blob(handle, "notes", "text", text, &size) :
            nvs_get_str(handle, "text", text, &size);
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
    if (cart_flags() & CART_NOTE) return cart_save_note(text);
    nvs_handle_t handle;
    if (nvs_open("notes", NVS_READWRITE, &handle) != ESP_OK) return false;
    esp_err_t result;
    if (*text) {
        result = secure_store_enabled() ? secure_set_blob(handle, "notes", "text", text, strlen(text) + 1) :
            nvs_set_str(handle, "text", text);
    } else {
        result = nvs_erase_key(handle, "text");
        if (result == ESP_ERR_NVS_NOT_FOUND) result = ESP_OK;
    }
    if (result == ESP_OK) result = nvs_commit(handle);
    nvs_close(handle);
    return result == ESP_OK;
}

// Calendar belongs to Core and survives removal of individual applications.
static bool load_agenda(uint8_t *records)
{
    nvs_handle_t handle;
    esp_err_t result = nvs_open("calendar", NVS_READONLY, &handle);
    if (result == ESP_ERR_NVS_NOT_FOUND) return true;
    if (result != ESP_OK) return false;
    size_t size = AGENDA_BYTES;
    result = secure_get_blob(handle, "calendar", "agenda_v1", records, &size);
    nvs_close(handle);
    return result == ESP_ERR_NVS_NOT_FOUND || (result == ESP_OK && size == AGENDA_BYTES);
}

static bool save_agenda(const uint8_t *records)
{
    nvs_handle_t handle;
    if (nvs_open("calendar", NVS_READWRITE, &handle) != ESP_OK) return false;
    bool ok = secure_set_blob(handle, "calendar", "agenda_v1", records, AGENDA_BYTES) == ESP_OK &&
              nvs_commit(handle) == ESP_OK;
    nvs_close(handle);
    return ok;
}

static bool load_clock(TimePrefs *prefs)
{
    nvs_handle_t handle;
    esp_err_t result = nvs_open("calendar", NVS_READONLY, &handle);
    if (result == ESP_ERR_NVS_NOT_FOUND) return true;
    if (result != ESP_OK) return false;
    size_t size = sizeof *prefs;
    result = secure_get_blob(handle, "calendar", "clock_v1", prefs, &size);
    nvs_close(handle);
    return result == ESP_ERR_NVS_NOT_FOUND || (result == ESP_OK && size == sizeof *prefs);
}

static bool save_clock(const TimePrefs *prefs)
{
    nvs_handle_t handle;
    if (nvs_open("calendar", NVS_READWRITE, &handle) != ESP_OK) return false;
    bool ok = secure_set_blob(handle, "calendar", "clock_v1", prefs, sizeof *prefs) == ESP_OK &&
              nvs_commit(handle) == ESP_OK;
    nvs_close(handle);
    TimePrefs stored = {0};
    return ok && load_clock(&stored) && !memcmp(&stored, prefs, sizeof stored);
}

static bool load_organizer(void)
{
    if (!organizer_load(org_records())) return false;
    // Keep pending legacy reminders visible before a guest has been approved.
    for (unsigned i = 0; i < ORG_SLOTS; ++i)
        if (org_records()[i * ORG_RECORD + 4] == 1) org_preferences()[8] = 4;
    nvs_handle_t handle;
    esp_err_t rc = nvs_open("calendar", NVS_READONLY, &handle);
    if (rc == ESP_ERR_NVS_NOT_FOUND) return true;
    if (rc != ESP_OK) return false;
    size_t n = ORG_PREFS;
    rc = secure_get_blob(handle, "calendar", "services_v1", org_preferences(), &n);
    nvs_close(handle);
    return rc == ESP_ERR_NVS_NOT_FOUND || (rc == ESP_OK && n == ORG_PREFS);
}

static bool save_preferences(const uint8_t *prefs)
{
    nvs_handle_t handle;
    if (nvs_open("calendar", NVS_READWRITE, &handle) != ESP_OK) return 0;
    bool ok = secure_set_blob(handle, "calendar", "services_v1", prefs, ORG_PREFS) == ESP_OK &&
              nvs_commit(handle) == ESP_OK;
    uint8_t stored[ORG_PREFS];
    size_t length = ORG_PREFS;
    ok = ok && secure_get_blob(handle, "calendar", "services_v1", stored, &length) == ESP_OK &&
         length == ORG_PREFS && !memcmp(stored, prefs, length);
    nvs_close(handle);
    return ok;
}

int org_commit(unsigned preferences)
{
    if (preferences) return cart_save_preferences(save_preferences);
    return cart_flags() & CART_ORGANIZER ? cart_save_records() : organizer_save(org_records());
}

static void console_line(const char *text)
{
    puts(text);
}

void app_main(void)
{
    setvbuf(stdout, NULL, _IONBF, 0);
    console_init();
    if (!secure_store_boot()) {
        puts("SECURE DENIED");
        return;
    }
    const esp_app_desc_t *app = esp_app_get_description();
    const uint8_t *hash = app->app_elf_sha256;
    printf("Build: %02x%02x%02x%02x\n", hash[0], hash[1], hash[2], hash[3]);
    const uint32_t core = tasc_identity();
    ESP_ERROR_CHECK(core == TASC_EXPECTED_CORE ? ESP_OK : ESP_ERR_INVALID_STATE);
    printf("Core: %s\n", core == CORE_RUST ? "rust" : "tinygo");
    const EventDriver events = {
        event_selected, event_open, event_action, event_info, event_access, event_report, millis, event_widgets, event_input
    };
    const Platform platform = {
        .target = CONFIG_IDF_TARGET,
        .version = app->version,
        .free_heap = report_heap,
        .init_storage = init_storage,
        .line = console_line,
        .load_note = notes_load,
        .save_note = notes_save,
        .app = notes_app,
        .can_write = notes_can_write,
        .set_access = notes_set_access,
        .manage = manager_command,
        .available = manager_available,
        .load_display = load_display,
        .save_display = save_display,
        .events = &events,
        .load_power = load_power,
        .save_power = save_power,
        .load_agenda = load_agenda,
        .save_agenda = save_agenda,
        .load_clock = load_clock,
        .save_clock = save_clock,
        .load_organizer = load_organizer,
        .service_kind = manager_service,
    };
    static Shell shell;
    shell_boot(&shell, &platform);
#if TASC_BOARD_REV && !defined(TASC_UART_FIXTURE)
    peripherals_attach(&tdeck_sensors);
#endif
    uint32_t last_poll = millis();
    for (;;) {
        unsigned char byte;
        unsigned poll_ms = (shell.power & POWER_SAVING) ? 1000 : 200;
        // Keep consuming RX even during long console transfers.
        if (peripherals_active() && millis() - last_poll >= 100) {
            last_poll = millis();
            shell_poll(&shell);
        }
        TickType_t wait = peripherals_active() ? pdMS_TO_TICKS(100) :
            finder_timed(&shell.finder) ? pdMS_TO_TICKS(200) :
            shell.core.page == TIMER ? pdMS_TO_TICKS(poll_ms) :
            shell.calendar.now ? pdMS_TO_TICKS(1000) : portMAX_DELAY;
        if (console_read(&byte, wait) != 1) {
            last_poll = millis();
            shell_poll(&shell);
        } else if (shell_receive(&shell, byte)) {
            esp_restart();
        }
    }
}
