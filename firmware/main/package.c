// SPDX-License-Identifier: MPL-2.0
#include "package.h"

#include <string.h>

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
        size > PACKAGE_HEADER + 65536 + PACKAGE_DIGEST) return false;
    const uint8_t permissions = data[6], id_size = data[7];
    const uint32_t length = little32(data + 8), revision = little32(data + 12);
    if (memcmp(data, "TASC", 4) || data[4] != 0 || data[5] != 1 ||
        (permissions != NOTES_READ && permissions != NOTES_ALL) ||
        length != size - PACKAGE_HEADER - PACKAGE_DIGEST || !revision ||
        !id_size || id_size > 32 || id_size != strlen(trusted_id) ||
        memcmp(data + 16, trusted_id, id_size)) return false;
    for (size_t i = 16 + id_size; i < PACKAGE_HEADER; ++i) {
        if (data[i]) return false;
    }
    const uint8_t *module = data + PACKAGE_HEADER;
    if (memcmp(module, "\0asm\1\0\0\0", 8) ||
        memcmp(module + length, pin, PACKAGE_DIGEST) ||
        !package_matches(data, size - PACKAGE_DIGEST, pin)) return false;
    *out = (Package){module, length, revision, permissions};
    return true;
}

uint8_t package_grants(const Package *package, uint8_t policy)
{
    if (policy != NOTES_READ && policy != NOTES_ALL) return 0;
    return package->requested & policy;
}
