// SPDX-License-Identifier: MPL-2.0
#include "secure_store.h"
#include "console.h"
#include "freertos/FreeRTOS.h"
#include "psa/crypto.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// The provisioning console and host are trusted in these development builds.
// Never put keys in boot args, logs or NVS.
static psa_key_id_t device_key;
static uint8_t boot_mask[SECURE_IV];
static const uint8_t marker[16] = "TASC-SECURE-1\n";
enum { CHECK_AT = 128, KEY_BYTES = 32 };

bool secure_store_enabled(void) { return device_key != 0; }

static void wipe(void *data, size_t size)
{
    volatile uint8_t *p = data;
    while (size--) *p++ = 0;
}

bool secure_store_nonce(uint8_t wire[SECURE_IV])
{
    if (!secure_store_enabled() || psa_generate_random(wire, SECURE_IV) != PSA_SUCCESS) return false;
    // QEMU may reproduce a device's RNG after restoring a flash snapshot.
    // Also use an independent OS-generated random mask on every boot.
    for (unsigned i = 0; i < SECURE_IV; i++) wire[i] ^= boot_mask[i];
    return true;
}

static bool seal(const char *domain, const void *in, size_t size, uint8_t *wire)
{
    size_t written = 0;
    if (!secure_store_nonce(wire)) return false;
    return psa_aead_encrypt(device_key, PSA_ALG_GCM, wire, SECURE_IV,
                            (const uint8_t *)domain, strlen(domain), in, size,
                            wire + SECURE_IV, size + SECURE_TAG, &written) == PSA_SUCCESS &&
           written == size + SECURE_TAG;
}

static bool open_record(const char *domain, const uint8_t *wire, size_t size, void *out)
{
    size_t written = 0;
    if (psa_aead_decrypt(device_key, PSA_ALG_GCM, wire, SECURE_IV,
                         (const uint8_t *)domain, strlen(domain), wire + SECURE_IV, size + SECURE_TAG,
                         out, size, &written) == PSA_SUCCESS && written == size) return true;
    wipe(out, size);
    return false;
}

static bool receive_key(void)
{
    uint8_t material[2 * KEY_BYTES] = {0};
    unsigned n = 0;
    bool ok = false;
    for (;;) {
        uint8_t c;
        if (console_read(&c, portMAX_DELAY) != 1) goto done;
        if (c == '\n') break;
        if (n >= sizeof material * 2) goto done;
        if (c >= '0' && c <= '9') c -= '0';
        else if (c >= 'a' && c <= 'f') c -= 'a' - 10;
        else goto done;
        material[n / 2] = (uint8_t)(material[n / 2] << 4 | c);
        n++;
    }
    if (n != sizeof material * 2) goto done;
    uint8_t zeroes[KEY_BYTES] = {0};
    if (!memcmp(material, zeroes, KEY_BYTES) || !memcmp(material + KEY_BYTES, zeroes, KEY_BYTES)) goto done;
    psa_key_attributes_t attributes = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_usage_flags(&attributes, PSA_KEY_USAGE_ENCRYPT | PSA_KEY_USAGE_DECRYPT);
    psa_set_key_algorithm(&attributes, PSA_ALG_GCM);
    psa_set_key_type(&attributes, PSA_KEY_TYPE_AES);
    psa_set_key_bits(&attributes, 256);
    ok = psa_import_key(&attributes, material, KEY_BYTES, &device_key) == PSA_SUCCESS;
    psa_reset_key_attributes(&attributes);
    memcpy(boot_mask, material + KEY_BYTES, sizeof boot_mask);
done:
    wipe(material, sizeof material);
    return ok;
}

static bool erased(const uint8_t *bytes, size_t size)
{
    for (size_t i = 0; i < size; i++) if (bytes[i] != 0xff) return false;
    return true;
}

static bool fresh_partition(const char *label, unsigned start)
{
    const esp_partition_t *p = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_ANY, label);
    if (!p || p->size < start) return false;
    uint8_t buf[4096];
    for (unsigned i = start; i < p->size; i += sizeof buf) {
        size_t n = p->size - i;
        if (n > sizeof buf) n = sizeof buf;
        if (esp_partition_read(p, i, buf, n) != ESP_OK || !erased(buf, n)) return false;
    }
    return true;
}

bool secure_store_boot(void)
{
    // New protected devices never use legacy appdb snapshots. A second
    // marker prevents a torn header from switching an initialized device
    // to the legacy path. No migration or destructive recovery at boot.
    const esp_partition_t *p = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, 0x41, "appdb");
    uint8_t first[sizeof marker];
    struct {
        uint8_t magic[sizeof marker];
        uint8_t verifier[sizeof marker + SECURE_OVERHEAD];
    } check;
    if (!p || esp_partition_read(p, 0, first, sizeof first) != ESP_OK ||
        esp_partition_read(p, CHECK_AT, &check, sizeof check) != ESP_OK) return false;
#if TASC_BOARD_REV
    // A board never falls back to plaintext. Only a wholly erased volume
    // can be enrolled. A torn marker or verifier must fail closed.
    bool create = erased(first, sizeof first);
    if (!create && memcmp(first, marker, sizeof marker)) return false;
    const unsigned start = 0;
#else
    if (memcmp(first, marker, strlen((const char *)marker))) {
        return memcmp(first, "TASC", 4) && memcmp(check.magic, marker, sizeof marker);
    }
    bool create = erased((uint8_t *)&check, sizeof check);
    const unsigned start = strlen((const char *)marker);
#endif
    if (create) {
        if (!fresh_partition("appdb", start) ||
            !fresh_partition("nvs", 0) || !fresh_partition("apps", 0) ||
            !fresh_partition("appblocks", 0) || !fresh_partition("organizer", 0)) return false;
    } else if (memcmp(check.magic, marker, sizeof marker)) return false;
    if (psa_crypto_init() != PSA_SUCCESS) return false;
#if TASC_BOARD_REV
    // Native USB can re-enumerate on reset. Wait for a fresh host request
    // before prompting, so an old buffered prompt cannot trigger a key write.
    puts("BOARD CONSOLE");
    char challenge[17] = {0};
    for (unsigned i = 0; i < 18; ++i) {
        uint8_t c;
        if (console_read(&c, portMAX_DELAY) != 1) return false;
        if (!i) { if (c != '?') return false; }
        else if (i == 17) { if (c != '\n') return false; }
        else if ((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) challenge[i-1] = (char)c;
        else return false;
    }
    printf("SECURE %s %s\n", create ? "CREATE" : "UNLOCK", challenge);
#else
    puts(create ? "SECURE CREATE" : "SECURE UNLOCK");
#endif
    if (!receive_key()) return false;
    const char *domain = "Tasc/device/v1/check";
    if (create) {
        memcpy(check.magic, marker, sizeof marker);
        if (!seal(domain, marker, sizeof marker, check.verifier) ||
            esp_partition_write(p, CHECK_AT, &check, sizeof check) != ESP_OK ||
            esp_partition_read(p, CHECK_AT, &check, sizeof check) != ESP_OK ||
            memcmp(check.magic, marker, sizeof marker)) return false;
    }
    uint8_t clear[sizeof marker];
    if (!open_record(domain, check.verifier, sizeof clear, clear) || memcmp(clear, marker, sizeof clear))
        return false;
#if TASC_BOARD_REV
    // Publish the header only after verifying the newly written record.
    if (create && (esp_partition_write(p, 0, marker, sizeof marker) != ESP_OK ||
                   esp_partition_read(p, 0, first, sizeof first) != ESP_OK ||
                   memcmp(first, marker, sizeof marker))) return false;
#endif
    puts("SECURE READY");
    return true;
}

esp_err_t secure_get_blob(nvs_handle_t handle, const char *space, const char *key, void *out, size_t *size)
{
    if (!secure_store_enabled()) return nvs_get_blob(handle, key, out, size);
    const size_t limit = stored_size(*size);
    uint8_t *wire = malloc(limit);
    if (!wire) return ESP_ERR_NO_MEM;
    size_t used = limit;
    esp_err_t error = nvs_get_blob(handle, key, wire, &used);
    if (error == ESP_OK) {
        char domain[80];
        int n = snprintf(domain, sizeof domain, "Tasc/device/v1/nvs/%s/%s", space, key);
        if (used <= SECURE_OVERHEAD || used > limit || n < 0 || (size_t)n >= sizeof domain ||
            !open_record(domain, wire, used - SECURE_OVERHEAD, out)) error = ESP_FAIL;
        else *size = used - SECURE_OVERHEAD;
    }
    free(wire);
    return error;
}

esp_err_t secure_set_blob(nvs_handle_t handle, const char *space, const char *key, const void *in, size_t size)
{
    if (!secure_store_enabled()) return nvs_set_blob(handle, key, in, size);
    char domain[80];
    int n = snprintf(domain, sizeof domain, "Tasc/device/v1/nvs/%s/%s", space, key);
    if (n < 0 || (size_t)n >= sizeof domain) return ESP_FAIL;
    uint8_t *wire = malloc(stored_size(size));
    if (!wire) return ESP_ERR_NO_MEM;
    esp_err_t error = seal(domain, in, size, wire) ?
        nvs_set_blob(handle, key, wire, stored_size(size)) : ESP_FAIL;
    free(wire);
    return error;
}

static bool block_domain(char *out, size_t length, const esp_partition_t *part, size_t at, unsigned index)
{
    int n = snprintf(out, length, "Tasc/device/v1/%s/%zu/%u", part->label, at, index);
    return n >= 0 && (size_t)n < length;
}

bool secure_read(const esp_partition_t *part, size_t at, unsigned index, void *out, size_t size)
{
    if (!secure_store_enabled()) return esp_partition_read(part, at, out, size) == ESP_OK;
    char domain[80];
    uint8_t *wire = malloc(stored_size(size));
    if (!wire) return false;
    bool ok = block_domain(domain, sizeof domain, part, at, index) &&
              esp_partition_read(part, at, wire, stored_size(size)) == ESP_OK &&
              open_record(domain, wire, size, out);
    free(wire);
    return ok;
}

bool secure_write(const esp_partition_t *part, size_t at, unsigned index, const void *in, size_t size)
{
    if (!secure_store_enabled()) return esp_partition_write(part, at, in, size) == ESP_OK;
    char domain[80];
    uint8_t *wire = malloc(stored_size(size));
    if (!wire) return false;
    bool ok = block_domain(domain, sizeof domain, part, at, index) && seal(domain, in, size, wire) &&
              esp_partition_write(part, at, wire, stored_size(size)) == ESP_OK;
    free(wire);
    return ok;
}
