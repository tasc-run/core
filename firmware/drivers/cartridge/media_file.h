// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdio.h>
#include <stdint.h>

// The verifier authenticates an entire bounded TASCSEC/1 envelope, using the
// caller's active cartridge key. It never owns the stream or the context.
typedef bool (*MediaFileVerify)(FILE *file, size_t size, void *ctx);

typedef struct {
    char current[128], backup[128], stage[128];
    FILE *reader, *writer;
    MediaFileVerify verify;
    void *context;
    size_t size;
    uint8_t tag[16];
    bool read_only, recovered, fresh, active;
} MediaFile;

// The driver owns the three reserved 8.3 names TASC.SEC, TASC.BAK, TASC.NEW.
// One writer, serialized by the system. Keep the root mounted until close.
// Call close before reusing an initialized MediaFile, including after failure.
bool media_file_open(MediaFile *m, const char *root, bool read_only, MediaFileVerify verify, void *ctx);
bool media_file_create(MediaFile *m, const char *root, MediaFileVerify verify, void *ctx);
size_t media_file_size(const MediaFile *m);
// Borrowed handles. Begin accepts only the encrypted stream. Do not fclose.
FILE *media_file_read(MediaFile *m);
FILE *media_file_begin(MediaFile *m);
bool media_file_commit(MediaFile *m);
void media_file_abort(MediaFile *m);
void media_file_close(MediaFile *m);
