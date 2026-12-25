// SPDX-License-Identifier: MPL-2.0
#include "media_crypto.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// The host harness supplies transient fixtures via pipes, never on disk.
// Full images are held only by this test harness, outside the streaming codec.
typedef struct {
    uint8_t *bytes;
    size_t size, cursor, passes;
    bool swap;
} Buffer;

static bool read_bytes(void *ctx, size_t offset, void *bytes, size_t size)
{
    Buffer *b = ctx;
    if (offset > b->size || size > b->size - offset) return false;
    memcpy(bytes, b->bytes + offset, size);
    if (b->swap && offset == MEDIA_OVERHEAD - 16 && ++b->passes == 2)
        ((uint8_t *)bytes)[0] ^= 1;
    return true;
}

static bool append(void *ctx, const void *bytes, size_t size)
{
    Buffer *b = ctx;
    if (size > b->size - b->cursor) return false;
    memcpy(b->bytes + b->cursor, bytes, size);
    b->cursor += size;
    return true;
}

int main(void)
{
    uint8_t key[32], size[4];
    assert(fread(key, 1, sizeof key, stdin) == sizeof key);
    assert(fread(size, 1, sizeof size, stdin) == sizeof size);
    size_t n = (size_t)size[0] << 24 | (size_t)size[1] << 16 | (size_t)size[2] << 8 | size[3];
    assert(n && n <= MEDIA_LIMIT);
    Buffer clear = { .bytes = malloc(n), .size = n };
    Buffer sealed = { .bytes = malloc(n + MEDIA_OVERHEAD), .size = n + MEDIA_OVERHEAD };
    assert(clear.bytes && sealed.bytes);
    assert(fread(sealed.bytes, 1, sealed.size, stdin) == sealed.size);
    assert(media_verify(key, sealed.size, read_bytes, &sealed));
    assert(!media_verify(key, MEDIA_OVERHEAD, read_bytes, &sealed));
    assert(!media_verify(key, MEDIA_LIMIT + MEDIA_OVERHEAD + 1, read_bytes, &sealed));
    assert(!media_verify(key, sealed.size - 1, read_bytes, &sealed));
    assert(!media_verify(key, sealed.size + 1, read_bytes, &sealed));
    key[0] ^= 1;
    assert(!media_decrypt(key, sealed.size, read_bytes, &sealed, append, &clear));
    key[0] ^= 1;
    size_t edits[] = {0, 10, 22, 62, sealed.size - 1};
    for (size_t i = 0; i < sizeof edits / sizeof edits[0]; i++) {
        sealed.bytes[edits[i]] ^= 1;
        assert(!media_decrypt(key, sealed.size, read_bytes, &sealed, append, &clear));
        sealed.bytes[edits[i]] ^= 1;
    }
    sealed.swap = true;
    assert(!media_decrypt(key, sealed.size, read_bytes, &sealed, append, &clear));
    assert(clear.cursor == 0);
    sealed.swap = false;
    assert(media_decrypt(key, sealed.size, read_bytes, &sealed, append, &clear));
    assert(clear.cursor == n);
    assert(!media_encrypt(key, 0, read_bytes, &clear, append, &sealed));
    assert(!media_encrypt(key, MEDIA_LIMIT + 1, read_bytes, &clear, append, &sealed));
    assert(media_encrypt(key, n, read_bytes, &clear, append, &sealed));
    assert(sealed.cursor == sealed.size);
    FILE *file = tmpfile();
    assert(file && media_write_file(file, sealed.bytes, sealed.size));
    assert(media_verify(key, sealed.size, media_read_file, file));
    assert(fclose(file) == 0);
    assert(fwrite(sealed.bytes, 1, sealed.size, stdout) == sealed.size);
    free(clear.bytes);
    free(sealed.bytes);
    return 0;
}
