// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

enum { MEDIA_OVERHEAD = 78, MEDIA_LIMIT = 3 * 1024 * 1024 };

// A successful callback transfers the full span. The source must allow replay.
// The sink stages changes until the whole operation succeeds. Discard its
// partial state on any failure. A decryption sink must never persist plaintext.
typedef bool (*MediaRead)(void *ctx, size_t offset, void *bytes, size_t size);
typedef bool (*MediaWrite)(void *ctx, const void *bytes, size_t size);

bool media_read_file(void *ctx, size_t offset, void *bytes, size_t size);
bool media_write_file(void *ctx, const void *bytes, size_t size);

// Keys are 32 random bytes, not strings. The caller owns and wipes its copy.
// Decryption verifies the entire image before delivering any plaintext and
// checks each ciphertext block again before use, even on mutable media.
bool media_verify(const uint8_t key[32], size_t sealed_size, MediaRead source, void *in);
bool media_decrypt(const uint8_t key[32], size_t sealed_size, MediaRead source, void *in,
                   MediaWrite sink, void *out);
bool media_encrypt(const uint8_t key[32], size_t clear_size, MediaRead source, void *in,
                   MediaWrite sink, void *out);
