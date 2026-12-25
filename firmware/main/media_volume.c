// SPDX-License-Identifier: MPL-2.0
#include "media_volume.h"
#include "media_crypto.h"
#include "cartridge.h"
#include "package.h"
#include "core.h"
#include "../drivers/cartridge/media_file.h"
#include "esp_heap_caps.h"
#include "mbedtls/base64.h"
#include "mbedtls/platform_util.h"
#include "psa/crypto.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if TASC_BOARD_REV
#include "../drivers/cartridge/tdeck_sd.h"
#define ROOT TDECK_SD_ROOT
#else
#include "../drivers/cartridge/ram_card.h"
#define ROOT RAM_CARD_ROOT
#endif

// The native codec accepts the canonical field order emitted by Tasc. Use
// offsets into one authenticated PSRAM image. Attachments never become paths.
enum { HEADER = 75, APPS = 3, NOTE = 3, AGENDA = 4, CALC = 5, PEOPLE = 6, FIELDS = 7 };
typedef struct { size_t begin, end; } Span;
typedef struct {
    uint8_t *bytes;
    size_t size, cursor;
    Span values[FIELDS], generation;
    uint64_t revision;
} Image;
typedef struct {
    MediaFile file;
    uint8_t key[32];
    Image image;
    bool mounted, online;
#if !TASC_BOARD_REV
    FILE *incoming;
    size_t remaining;
#endif
} Session;
static Session volume;
static const char *const names[] = {"calendar","clock","tasks","note","organizer","calculator","contacts"};

static void *external(size_t size)
{
    return heap_caps_malloc(size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
}

static void discard(Image *image)
{
    if (image->bytes) mbedtls_platform_zeroize(image->bytes, image->size);
    free(image->bytes);
    memset(image, 0, sizeof *image);
}

static bool source(void *ctx, size_t offset, void *data, size_t size)
{
    const Image *image = ctx;
    if (offset > image->size || size > image->size - offset) return false;
    memcpy(data, image->bytes + offset, size);
    return true;
}

static bool append(void *ctx, const void *data, size_t size)
{
    Image *image = ctx;
    if (size > image->size - image->cursor) return false;
    memcpy(image->bytes + image->cursor, data, size);
    image->cursor += size;
    return true;
}

static bool take(Image *im, const char *literal)
{
    size_t n = strlen(literal);
    if (n > im->size - im->cursor || memcmp(im->bytes + im->cursor, literal, n)) return false;
    im->cursor += n;
    return true;
}

static bool string_span(Image *im, Span *span, bool escapes)
{
    if (!take(im, "\"")) return false;
    span->begin = im->cursor;
    while (im->cursor < im->size) {
        uint8_t c = im->bytes[im->cursor++];
        if (c == '"') { span->end = im->cursor - 1; return true; }
        if (c < 32) return false;
        if (c == '\\' && (!escapes || im->cursor >= im->size ||
            !strchr("\\\"n", im->bytes[im->cursor++]))) return false;
    }
    return false;
}

static bool same(const Image *im, Span token, const char *text)
{
    return token.end - token.begin == strlen(text) && !memcmp(im->bytes + token.begin, text, strlen(text));
}

static bool quoted_field(Image *im, unsigned index)
{
    char field[32];
    snprintf(field, sizeof field, "\"%s\":", names[index]);
    return take(im, field) && string_span(im, &im->values[index], index == NOTE);
}

// Retain attachments verbatim. Validate the structure and encoded size
// without allocating decoded photos, maps or auxiliary databases.
static bool files(Image *im)
{
    if (!take(im, ",\"files\":[")) return false;
    if (take(im, "]")) return true;
    for (unsigned count = 0; count < 32; ++count) {
        if (!take(im, "{")) return false;
        unsigned seen = 0;
        for (unsigned n = 0; n < 3; ++n) {
            Span field, value;
            if ((n && !take(im, ",")) || !string_span(im, &field, false) || !take(im, ":")) return false;
            if (same(im, field, "name")) {
                if (!string_span(im, &value, true) || value.end == value.begin || value.end - value.begin > 256)
                    return false;
                seen |= 1;
            } else if (same(im, field, "kind")) {
                if (!string_span(im, &value, false) || (!same(im, value, "map") &&
                    !same(im, value, "photo") && !same(im, value, "database"))) return false;
                seen |= 2;
            } else if (same(im, field, "data")) {
                if (!string_span(im, &value, false) || value.end == value.begin ||
                    (value.end - value.begin) % 4 || value.end - value.begin > 2 * 1024 * 1024) return false;
                seen |= 4;
            } else return false;
        }
        if (seen != 7 || !take(im, "}")) return false;
        if (take(im, "]")) return true;
        if (!take(im, ",")) return false;
    }
    return false;
}

// Bound DMA inputs to internal memory even for multi-megabyte PSRAM bodies.
static bool body_hash(const Image *im, uint8_t digest[32])
{
    psa_hash_operation_t op = PSA_HASH_OPERATION_INIT;
    uint8_t block[1024];
    size_t written;
    bool ok = psa_hash_setup(&op, PSA_ALG_SHA_256) == PSA_SUCCESS;
    for (size_t offset = HEADER; ok && offset < im->size; ) {
        size_t n = im->size - offset;
        if (n > sizeof block) n = sizeof block;
        memcpy(block, im->bytes + offset, n);
        ok = psa_hash_update(&op, block, n) == PSA_SUCCESS;
        offset += n;
    }
    ok = ok && psa_hash_finish(&op, digest, 32, &written) == PSA_SUCCESS && written == 32;
    psa_hash_abort(&op);
    mbedtls_platform_zeroize(block, sizeof block);
    return ok;
}

static bool parse(Image *im)
{
    im->cursor = 0;
    if (im->size <= HEADER || !take(im, "TASCART/")) return false;
    unsigned version = im->bytes[im->cursor++] - '0';
    if (!take(im, "\n") || im->bytes[HEADER - 1] != '\n') return false;
    uint8_t digest[32];
    char hex[65] = {0};
    memcpy(hex, im->bytes + im->cursor, 64);
    uint8_t computed[32];
    if (!package_hex(hex, digest, sizeof digest) || !body_hash(im, computed) ||
        memcmp(computed, digest, sizeof digest)) return false;
    im->cursor = HEADER;
    Span id;
    if (!take(im, "{\"id\":") || !string_span(im, &id, false) || id.end - id.begin != 36) return false;
    for (unsigned i = 0; i < 36; ++i) {
        char c = im->bytes[id.begin + i];
        if ((i == 8 || i == 13 || i == 18 || i == 23) ? c != '-' : !strchr("0123456789abcdef", c)) return false;
    }
    if (!take(im, ",\"generation\":")) return false;
    im->generation.begin = im->cursor;
    while (im->cursor < im->size) {
        unsigned digit = im->bytes[im->cursor] - '0';
        if (digit > 9) break;
        if (im->cursor > im->generation.begin && !im->revision) return false;
        im->revision = im->revision * 10 + digit;
        if (im->revision > 9007199254740991ULL) return false;
        ++im->cursor;
    }
    im->generation.end = im->cursor;
    if (im->generation.begin == im->cursor || !take(im, ",\"apps\":{")) return false;
    for (unsigned i = 0; i < APPS; ++i)
        if ((i && !take(im, ",")) || !quoted_field(im, i)) return false;
    if (!take(im, "},") || !quoted_field(im, NOTE) || !take(im, ",") ||
        !quoted_field(im, AGENDA) || !files(im)) return false;
    if (take(im, ",\"databases\":{")) {
        bool first = quoted_field(im, CALC);
        if (!first && !quoted_field(im, PEOPLE)) return false;
        if (take(im, ",") && !quoted_field(im, first ? PEOPLE : CALC)) return false;
        if (!take(im, "}")) return false;
    }
    unsigned expected = im->values[PEOPLE].begin ? 3 : im->values[CALC].begin ? 2 : 1;
    return version == expected && take(im, "}") && im->cursor == im->size;
}

static bool bind_field(const Image *im, unsigned index)
{
    Span field = im->values[index];
    if (!field.begin) return index == CALC || index == PEOPLE;
    const uint8_t *data = im->bytes + field.begin;
    size_t size = field.end - field.begin, n = 0;
    if (index == NOTE) {
        uint8_t note[NOTE_BYTES + 1];
        for (size_t i = 0; i < size; ++i) {
            if (n >= NOTE_BYTES) return false;
            uint8_t c = data[i];
            if (c == '\\') { c = data[++i]; if (c == 'n') c = '\n'; }
            note[n++] = c;
        }
        return cart_load(index, note, n);
    }
    if (!size || size % 4 || size > 21848) return false;
    uint8_t *binary = heap_caps_malloc(size, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (!binary) return false;
    bool ok = !mbedtls_base64_decode(binary, size, &n, data, size) && cart_load(index, binary, n);
    mbedtls_platform_zeroize(binary, size);
    free(binary);
    return ok;
}

static const char *bind_image(unsigned flags)
{
    Image *image = &volume.image;
    image->size = media_file_size(&volume.file) - MEDIA_OVERHEAD;
    if (image->size > MEDIA_LIMIT || !(image->bytes = external(image->size))) return "Cartridge RAM unavailable";
    if (!media_decrypt(volume.key, image->size + MEDIA_OVERHEAD, media_read_file, media_file_read(&volume.file),
                       append, image) || image->cursor != image->size) return "Cannot decrypt cartridge";
    if (!parse(image)) return "Invalid cartridge format";
    static const unsigned sources[] = { CART_APPS, CART_APPS, CART_APPS, CART_NOTE, CART_ORGANIZER, CART_DATABASE, CART_CONTACTS };
    for (unsigned i = 0; i < FIELDS; ++i)
        if ((flags & sources[i]) && !bind_field(image, i)) return "Invalid cartridge field";
    return NULL;
}

static bool verify(FILE *file, size_t size, void *key)
{
    return media_verify(key, size, media_read_file, file);
}

bool volume_active(void) { return volume.mounted; }

bool volume_close(void)
{
    bool ok = true;
    media_file_close(&volume.file);
    discard(&volume.image);
#if TASC_BOARD_REV
    if (volume.online) ok = tdeck_sd_unmount();
#else
    if (volume.incoming && fclose(volume.incoming)) ok = false;
    if (volume.online && !ram_card_unmount()) ok = false;
#endif
    mbedtls_platform_zeroize(&volume, sizeof volume);
    return ok;
}

// QEMU receives the complete encrypted image. The SD target never accepts
// disk writes over this interface and never formats an inserted card.
const char *volume_command(char *command, unsigned flags)
{
    if (!(flags & CART_PROTECTED)) return "Protected device required";
#if !TASC_BOARD_REV
    if (!strncmp(command, "disk ", 5)) {
        const char *s = command + 5;
        if (volume.online || !*s || strlen(s) > 7 || strspn(s, "0123456789") != strlen(s)) return "Bad disk length";
        volume.remaining = strtoul(s, NULL, 10);
        if (volume.remaining <= MEDIA_OVERHEAD || volume.remaining > MEDIA_LIMIT + MEDIA_OVERHEAD ||
            !(volume.online = ram_card_mount())) return "Simulated disk unavailable";
        volume.incoming = fopen(ROOT "/TASC.SEC", "wb");
        return volume.incoming ? NULL : "Simulated disk open failed";
    }
    if (!strncmp(command, "block ", 6)) {
        uint8_t bytes[384];
        size_t n = strlen(command + 6) / 2;
        if (!volume.incoming || !n || n > sizeof bytes || n > volume.remaining ||
            !package_hex(command + 6, bytes, n) || fwrite(bytes, 1, n, volume.incoming) != n) return "Bad disk block";
        volume.remaining -= n;
        return NULL;
    }
#endif
    if (strncmp(command, "unlock ", 7) || volume.mounted) return "Invalid cartridge command";
    bool decoded = package_hex(command + 7, volume.key, sizeof volume.key);
    mbedtls_platform_zeroize(command + 7, strlen(command + 7));
    if (!decoded) return "Invalid cartridge code";
#if TASC_BOARD_REV
    if (!(volume.online = tdeck_sd_mount(TASC_BOARD_REV))) return "SD card unavailable";
#else
    if (!volume.incoming || volume.remaining) return "Incomplete disk";
    int status = fclose(volume.incoming);
    volume.incoming = NULL;
    if (status) return "Simulated disk error";
#endif
    if (!media_file_open(&volume.file, ROOT, flags & CART_READ_ONLY, verify, volume.key))
        return "Cannot authenticate cartridge";
    const char *error = bind_image(flags);
    if (error) return error;
    volume.mounted = true;
    return NULL;
}

static bool replace_field(Image *next, unsigned index, const uint8_t *data, size_t size)
{
    const Image *old = &volume.image;
    if (old->revision >= 9007199254740991ULL) return false;
    Span field = old->values[index];
    char prefix[40] = "", suffix[4] = "";
    if (!field.begin) {
        if (index < CALC) return false;
        bool existing = old->values[CALC].begin || old->values[PEOPLE].begin;
        field.begin = field.end = old->size - (existing ? 2 : 1);
        snprintf(prefix, sizeof prefix, "%s\"%s\":\"", existing ? "," : ",\"databases\":{", names[index]);
        strcpy(suffix, existing ? "\"" : "\"}");
    }
    char revision[24];
    int digits = snprintf(revision, sizeof revision, "%llu", (unsigned long long)old->revision + 1);
    size_t encoded = 4 * ((size + 2) / 3);
    if (index == NOTE) {
        encoded = size;
        for (size_t i = 0; i < size; ++i)
            if (data[i] == '"' || data[i] == '\\' || data[i] == '\n') ++encoded;
    }
    next->size = old->size - (field.end - field.begin) - (old->generation.end - old->generation.begin)
                 + digits + encoded + strlen(prefix) + strlen(suffix);
    if (next->size > MEDIA_LIMIT || !(next->bytes = external(next->size))) return false;
    if (!append(next, old->bytes, old->generation.begin) || !append(next, revision, digits) ||
        !append(next, old->bytes + old->generation.end, field.begin - old->generation.end) ||
        !append(next, prefix, strlen(prefix))) return false;
    if (index == NOTE) {
        for (size_t i = 0; i < size; ++i) {
            uint8_t c = data[i];
            if (c == '"' || c == '\\' || c == '\n') {
                if (!append(next, "\\", 1)) return false;
                if (c == '\n') c = 'n';
            }
            if (!append(next, &c, 1)) return false;
        }
    } else {
        size_t used;
        if (encoded >= next->size - next->cursor ||
            mbedtls_base64_encode(next->bytes + next->cursor, encoded + 1, &used, data, size) ||
            used != encoded) return false;
        next->cursor += encoded;
    }
    if (!append(next, suffix, strlen(suffix)) || !append(next, old->bytes + field.end, old->size - field.end) ||
        next->cursor != next->size) return false;
    if (index == PEOPLE) next->bytes[8] = '3';
    if (index == CALC && next->bytes[8] == '1') next->bytes[8] = '2';
    uint8_t hash[32];
    if (!body_hash(next, hash)) return false;
    const char digits16[] = "0123456789abcdef";
    for (unsigned i = 0; i < sizeof hash; ++i) {
        next->bytes[10 + 2*i] = digits16[hash[i] >> 4];
        next->bytes[11 + 2*i] = digits16[hash[i] & 15];
    }
    return parse(next);
}

#if !TASC_BOARD_REV
// Only the virtual slot needs to return bytes to a backing file outside
// QEMU. The physical board commits directly to FAT without a serial mirror.
static bool mirror(void)
{
    FILE *f = media_file_read(&volume.file);
    if (!f || fseek(f, 0, SEEK_SET)) return false;
    printf("CART WRITE sealed ");
    const char digits[] = "0123456789abcdef";
    size_t left = media_file_size(&volume.file);
    while (left) {
        char hex[512];
        uint8_t bytes[256];
        size_t count = left < sizeof bytes ? left : sizeof bytes;
        if (fread(bytes, 1, count, f) != count) { putchar('\n'); return false; }
        for (size_t i = 0; i < count; ++i) {
            hex[2*i] = digits[bytes[i] >> 4];
            hex[2*i+1] = digits[bytes[i] & 15];
        }
        if (fwrite(hex, 2, count, stdout) != count) return false;
        left -= count;
    }
    putchar('\n');
    return true;
}
#endif

bool volume_save(const char *id, const uint8_t *bytes, size_t size)
{
    unsigned index = NOTE;
    while (index < FIELDS && strcmp(id, names[index])) ++index;
    if (!volume.mounted || volume.file.read_only || index == FIELDS) return false;
    Image next = {0};
    bool ok = replace_field(&next, index, bytes, size);
    FILE *out = ok ? media_file_begin(&volume.file) : NULL;
    if (!out || !media_encrypt(volume.key, next.size, source, &next, media_write_file, out) ||
        !media_file_commit(&volume.file)) {
        media_file_abort(&volume.file);
        discard(&next);
        return false;
    }
    discard(&volume.image);
    volume.image = next;
#if !TASC_BOARD_REV
    return mirror();
#else
    return true;
#endif
}
