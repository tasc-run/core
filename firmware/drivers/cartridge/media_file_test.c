// SPDX-License-Identifier: MPL-2.0
// Portable filesystem fault fixtures. The real cryptographic checks run in
// firmware/test/media_crypto.sh, independently of this deterministic verifier.
#define _DARWIN_C_SOURCE
#define _POSIX_C_SOURCE 200809L
#include "media_file.h"
#include <assert.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

enum { SIZE = 158 };
static bool verify(FILE *file, size_t size, void *ctx)
{
    unsigned char data[SIZE];
    if (size != SIZE || fread(data, 1, size, file) != size || data[10] != *(unsigned char *)ctx)
        return false;
    for (size_t i = 12; i < SIZE; ++i) if (data[i] != data[11]) return false;
    return true;
}

static void sample(FILE *file, unsigned char key, unsigned char version)
{
    unsigned char data[SIZE];
    memset(data, version, SIZE);
    memcpy(data, "TASCSEC/1\n", 10);
    data[10] = key;
    assert(file && fwrite(data, 1, SIZE, file) == SIZE);
}

static void write_image(const char *path, unsigned char key, unsigned char version)
{
    FILE *file = fopen(path, "wb");
    sample(file, key, version);
    assert(!fclose(file));
}

static void check(MediaFile *m, int version)
{
    assert(media_file_size(m) == SIZE);
    FILE *file = media_file_read(m);
    assert(file && !fseek(file, 11, SEEK_SET) && fgetc(file) == version);
    assert(media_file_read(m) == file && ftell(file) == 0);
}

int main(void)
{
    char root[] = "/tmp/tasc-file-XXXXXX";
    assert(mkdtemp(root));
    MediaFile m;
    unsigned char key = 123, other = 124;
    assert(!media_file_open(&m, root, false, verify, &key));
    assert(!media_file_create(&m, root, NULL, &key));
    assert(media_file_create(&m, root, verify, &key));
    assert(!media_file_read(&m) && !media_file_size(&m));
    sample(media_file_begin(&m), key, 1);
    assert(!media_file_begin(&m));
    media_file_abort(&m);
    assert(access(m.stage, F_OK) == -1);
    sample(media_file_begin(&m), key, 1);
    assert(media_file_commit(&m));
    check(&m, 1);
    media_file_close(&m);

    assert(!media_file_create(&m, root, verify, &key));
    assert(!media_file_open(&m, root, true, verify, &other));
    assert(media_file_open(&m, root, true, verify, &key));
    check(&m, 1);
    assert(!media_file_begin(&m));
    media_file_close(&m);

    assert(media_file_open(&m, root, false, verify, &key));
    sample(media_file_begin(&m), other, 2);
    assert(!media_file_commit(&m));
    check(&m, 1);
    sample(media_file_begin(&m), key, 2);
    assert(media_file_commit(&m));
    check(&m, 2);
    // Loss of power before publication leaves the current revision intact.
    write_image(m.stage, key, 3);
    media_file_close(&m);
    assert(media_file_open(&m, root, false, verify, &key));
    check(&m, 2);
    assert(!unlink(m.backup));
    assert(!rename(m.current, m.backup));
    media_file_close(&m);

    // Loss of power between the two renames. No writes on recovery.
    assert(media_file_open(&m, root, true, verify, &key));
    assert(m.recovered && access(m.current, F_OK) == -1 && access(m.stage, F_OK) == 0);
    check(&m, 2);
    media_file_close(&m);
    assert(media_file_open(&m, root, false, verify, &key));
    sample(media_file_begin(&m), key, 4);
    assert(media_file_commit(&m));
    check(&m, 4);
    assert(!m.recovered);
    // Stale base, changed during a write. Preserve the replacement.
    sample(media_file_begin(&m), key, 5);
    assert(!unlink(m.current));
    write_image(m.current, key, 6);
    assert(!media_file_commit(&m));
    media_file_close(&m);
    assert(media_file_open(&m, root, false, verify, &key));
    check(&m, 6);
    sample(media_file_begin(&m), key, 7);
    assert(media_file_commit(&m));
    check(&m, 7);

    // A corrupted primary must fail closed, even with a readable backup.
    assert(!truncate(m.current, 12));
    media_file_close(&m);
    assert(!media_file_open(&m, root, false, verify, &key));
    assert(!unlink(m.current));
    assert(media_file_open(&m, root, false, verify, &key));
    check(&m, 6);
    assert(!unlink(m.backup));
    media_file_close(&m);

    assert(media_file_create(&m, root, verify, &key));
    write_image(m.current, key, 8);
    assert(!truncate(m.current, 3 * 1024 * 1024 + 79));
    assert(!media_file_open(&m, root, false, verify, &key));
    assert(!unlink(m.current));
    // Reserved names must not follow symlinks or truncate unrelated files.
    assert(!symlink("/dev/null", m.current));
    assert(!media_file_open(&m, root, false, verify, &key));
    assert(!media_file_create(&m, root, verify, &key));
    assert(!unlink(m.current));
    assert(!rmdir(root));
    puts("PASS encrypted file staging, no-clobber, read-only, two rename faults, stale media and recovery");
}
