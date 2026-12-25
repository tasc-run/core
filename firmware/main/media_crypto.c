// SPDX-License-Identifier: MPL-2.0
#include "media_crypto.h"
#ifdef ESP_PLATFORM
#include "secure_store.h"
#endif
#include "psa/crypto.h"
#include "mbedtls/nist_kw.h"
#include "mbedtls/platform_util.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// The browser uses exactly this domain and binary framing in simulator/secure.ts.
static const uint8_t aad[] = "TASCSEC/1\ncartridge";
enum { CHUNK = 4096, TAG = 16, DIGEST = 32, KEY = 32 };
typedef struct {
    uint8_t magic[10], nonce[12], wrapped[40];
} Prefix;
_Static_assert(sizeof(Prefix) + TAG == MEDIA_OVERHEAD, "TASCSEC/1 framing");

typedef struct {
    Prefix prefix;
    uint8_t tag[TAG], input[CHUNK], output[CHUNK + 16];
    uint8_t hashes[];
} Work;

bool media_read_file(void *ctx, size_t offset, void *bytes, size_t size)
{
    FILE *file = ctx;
    return file && offset <= MEDIA_LIMIT + MEDIA_OVERHEAD && bytes &&
           fseek(file, (long)offset, SEEK_SET) == 0 && fread(bytes, 1, size, file) == size;
}

bool media_write_file(void *ctx, const void *bytes, size_t size)
{
    return ctx && bytes && fwrite(bytes, 1, size, ctx) == size;
}

static bool import_key(const uint8_t key[KEY], psa_algorithm_t algorithm, bool seal,
                       mbedtls_svc_key_id_t *id)
{
    psa_key_attributes_t a = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_type(&a, PSA_KEY_TYPE_AES);
    psa_set_key_bits(&a, KEY * 8);
    psa_set_key_algorithm(&a, algorithm);
    psa_set_key_usage_flags(&a, seal ? PSA_KEY_USAGE_ENCRYPT : PSA_KEY_USAGE_DECRYPT);
    psa_status_t status = psa_import_key(&a, key, KEY, id);
    psa_reset_key_attributes(&a);
    return status == PSA_SUCCESS;
}

// The mbed TLS KW API accepts only an AES key restricted to ECB_NO_PADDING.
// It performs the complete NIST KW operation including integrity verification.
static bool data_key(Prefix *p, const uint8_t recovery[KEY], bool seal, mbedtls_svc_key_id_t *id)
{
    mbedtls_svc_key_id_t wrapping;
    if (!import_key(recovery, PSA_ALG_ECB_NO_PADDING, seal, &wrapping)) return false;
    size_t written = 0;
    uint8_t raw[KEY];
    bool ok;
    if (seal) {
        memcpy(p->magic, aad, sizeof p->magic);
        ok = psa_generate_random(raw, sizeof raw) == PSA_SUCCESS &&
#ifdef ESP_PLATFORM
             secure_store_nonce(p->nonce) &&
#else
             psa_generate_random(p->nonce, sizeof p->nonce) == PSA_SUCCESS &&
#endif
             mbedtls_nist_kw_wrap(wrapping, MBEDTLS_KW_MODE_KW, raw, sizeof raw,
                                  p->wrapped, sizeof p->wrapped, &written) == PSA_SUCCESS &&
             written == sizeof p->wrapped;
    } else {
        ok = mbedtls_nist_kw_unwrap(wrapping, MBEDTLS_KW_MODE_KW, p->wrapped, sizeof p->wrapped,
                                    raw, sizeof raw, &written) == PSA_SUCCESS && written == sizeof raw;
    }
    if (psa_destroy_key(wrapping) != PSA_SUCCESS) ok = false;
    ok = ok && import_key(raw, PSA_ALG_GCM, seal, id);
    mbedtls_platform_zeroize(raw, sizeof raw);
    return ok;
}

enum Pass { SEAL, VERIFY, RECORD, REPLAY };
static bool stream(Work *w, enum Pass pass, mbedtls_svc_key_id_t key, size_t size,
                   MediaRead read, void *in, MediaWrite write, void *out)
{
    psa_aead_operation_t op = PSA_AEAD_OPERATION_INIT;
    bool ok = false;
    size_t total = 0, used = 0, tag_size = 0;
    psa_status_t setup = pass == SEAL ? psa_aead_encrypt_setup(&op, key, PSA_ALG_GCM) :
                                       psa_aead_decrypt_setup(&op, key, PSA_ALG_GCM);
    if (setup != PSA_SUCCESS ||
        psa_aead_set_lengths(&op, sizeof aad - 1, size) != PSA_SUCCESS ||
        psa_aead_set_nonce(&op, w->prefix.nonce, sizeof w->prefix.nonce) != PSA_SUCCESS ||
        psa_aead_update_ad(&op, aad, sizeof aad - 1) != PSA_SUCCESS) goto done;
    if (pass == SEAL && !write(out, &w->prefix, sizeof w->prefix)) goto done;

    for (size_t offset = 0; offset < size; offset += CHUNK) {
        size_t length = size - offset < CHUNK ? size - offset : CHUNK;
        if (!read(in, offset + (pass == SEAL ? 0 : sizeof w->prefix), w->input, length)) goto done;
        // Removable media can change after the authentication pass. Pin the
        // ciphertext of each block in RAM before passing any bytes to Core.
        if (pass == RECORD || pass == REPLAY) {
            uint8_t *hash = w->hashes + offset / CHUNK * DIGEST;
            if (pass == RECORD) {
                size_t written = 0;
                if (psa_hash_compute(PSA_ALG_SHA_256, w->input, length, hash, DIGEST, &written)
                    != PSA_SUCCESS || written != DIGEST) goto done;
            } else if (psa_hash_compare(PSA_ALG_SHA_256, w->input, length, hash, DIGEST)
                       != PSA_SUCCESS) goto done;
        }
        if (psa_aead_update(&op, w->input, length, w->output, sizeof w->output, &used)
            != PSA_SUCCESS) goto done;
        if (write && used && !write(out, w->output, used)) goto done;
        total += used;
    }
    if (pass == SEAL) {
        if (psa_aead_finish(&op, w->output, sizeof w->output, &used, w->tag, TAG, &tag_size)
            != PSA_SUCCESS || tag_size != TAG) goto done;
    } else if (psa_aead_verify(&op, w->output, sizeof w->output, &used, w->tag, TAG) != PSA_SUCCESS)
        goto done;
    ok = total + used == size && (!write || !used || write(out, w->output, used)) &&
         (pass != SEAL || write(out, w->tag, TAG));
done:
    psa_aead_abort(&op);
    return ok;
}

static bool process(const uint8_t key[KEY], size_t size, MediaRead read, void *in,
                    MediaWrite write, void *out, bool seal)
{
    static const uint8_t empty[KEY] = {0};
    if (!key || !memcmp(key, empty, KEY) || !read || !size || size > MEDIA_LIMIT ||
        psa_crypto_init() != PSA_SUCCESS) return false;
    size_t hashes = !seal && write ? (size + CHUNK - 1) / CHUNK * DIGEST : 0;
    Work *w = malloc(sizeof *w + hashes);
    if (!w) return false;
    bool ok = false;
    mbedtls_svc_key_id_t id;
    if (!seal && (!read(in, 0, &w->prefix, sizeof w->prefix) ||
                  memcmp(w->prefix.magic, aad, sizeof w->prefix.magic) ||
                  !read(in, sizeof w->prefix + size, w->tag, TAG))) goto done;
    if (!data_key(&w->prefix, key, seal, &id)) goto done;
    if (seal) ok = stream(w, SEAL, id, size, read, in, write, out);
    else {
        ok = stream(w, write ? RECORD : VERIFY, id, size, read, in, NULL, NULL);
        if (ok && write) ok = stream(w, REPLAY, id, size, read, in, write, out);
    }
    if (psa_destroy_key(id) != PSA_SUCCESS) ok = false;
done:
    mbedtls_platform_zeroize(w, sizeof *w + hashes);
    free(w);
    return ok;
}

bool media_verify(const uint8_t key[32], size_t size, MediaRead source, void *in)
{
    return media_decrypt(key, size, source, in, NULL, NULL);
}

bool media_decrypt(const uint8_t key[32], size_t size, MediaRead source, void *in,
                   MediaWrite sink, void *out)
{
    return size > MEDIA_OVERHEAD && process(key, size - MEDIA_OVERHEAD, source, in, sink, out, false);
}

bool media_encrypt(const uint8_t key[32], size_t size, MediaRead source, void *in,
                   MediaWrite sink, void *out)
{
    return sink && process(key, size, source, in, sink, out, true);
}
