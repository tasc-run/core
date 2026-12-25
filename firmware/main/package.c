// SPDX-License-Identifier: MPL-2.0
#include "package.h"
#include "../drivers/device.h"

#include <string.h>

bool package_hex(const char *input, uint8_t *out, size_t count)
{
    static const char digits[] = "0123456789abcdef";
    if (!input || strlen(input) != count * 2) return false;
    for (size_t i = 0; i < count; ++i) {
        const char *a = strchr(digits, input[2 * i]);
        const char *b = strchr(digits, input[2 * i + 1]);
        if (!a || !b) return false;
        out[i] = (uint8_t)((a - digits) * 16 + (b - digits));
    }
    return true;
}

static uint32_t little32(const uint8_t *bytes)
{
    return (uint32_t)bytes[0] | (uint32_t)bytes[1] << 8 |
           (uint32_t)bytes[2] << 16 | (uint32_t)bytes[3] << 24;
}

bool package_open(Package *out, const uint8_t *data, size_t size,
                  const char *trusted_id, const uint8_t *pin)
{
    if (!out || !data || !trusted_id || !pin ||
        size < PACKAGE_HEADER + 8 + PACKAGE_DIGEST ||
        size > PACKAGE_V1_HEADER + 65536 + PACKAGE_DIGEST) return false;
    const uint8_t format = data[4];
    const size_t header = format == 1 ? PACKAGE_V1_HEADER : PACKAGE_HEADER;
    const uint8_t permissions = data[6], id_size = data[7];
    const uint32_t length = little32(data + 8), revision = little32(data + 12);
    if (memcmp(data, "TASC", 4) || format > 1 ||
        (data[5] != ABI_NOTES && !(format == 1 && data[5] == ABI_EVENTS)) ||
        (permissions != NOTES_READ && permissions != NOTES_ALL) ||
        length < 8 || length > 65536 || size != header + length + PACKAGE_DIGEST || !revision ||
        !id_size || id_size > 32 || id_size != strlen(trusted_id) ||
        memcmp(data + 16, trusted_id, id_size)) return false;
    for (size_t i = 16 + id_size; i < PACKAGE_HEADER; ++i) {
        if (data[i]) return false;
    }
    const uint32_t minimum = FEATURE_DISPLAY | FEATURE_STORAGE;
    const uint32_t required = format ? little32(data + 48) : minimum;
    const uint32_t optional = format ? little32(data + 52) : 0;
    if ((required & minimum) != minimum || (required & optional) ||
        ((required | optional) & ~FEATURE_ALL)) return false;
    const uint8_t *module = data + header;
    if (memcmp(module, "\0asm\1\0\0\0", 8) ||
        memcmp(module + length, pin, PACKAGE_DIGEST) ||
        !package_matches(data, size - PACKAGE_DIGEST, pin)) return false;
    *out = (Package){.module = module, .size = length, .revision = revision,
                     .required = required, .optional = optional, .requested = permissions,
                     .format = format, .abi = data[5]};
    return true;
}

uint8_t package_grants(const Package *package, uint8_t policy)
{
    if (policy != NOTES_READ && policy != NOTES_ALL) return 0;
    return package->requested & policy;
}
