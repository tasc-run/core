// SPDX-License-Identifier: MPL-2.0
#ifndef ESP_PLATFORM
#define _POSIX_C_SOURCE 200809L
#endif
#include "media_file.h"
#include <errno.h>
#include <fcntl.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

enum { OVERHEAD = 78, MAX_FILE = 3 * 1024 * 1024 + OVERHEAD };
static const char magic[] = "TASCSEC/1\n";

// Missing, regular file, or unusable. Never treat an I/O failure as an
// invitation to create a new cartridge. FAT has no symbolic links.
static int probe(const char *path)
{
    struct stat status;
#ifdef ESP_PLATFORM
    int result = stat(path, &status);
#else
    int result = lstat(path, &status);
#endif
    if (result != 0) return errno == ENOENT ? 0 : -1;
    return S_ISREG(status.st_mode) ? 1 : -1;
}

static bool paths(MediaFile *m, const char *root, MediaFileVerify verify, void *ctx)
{
    if (!m) return false;
    *m = (MediaFile){0};
    if (!root || !*root || !verify || strlen(root) + sizeof "/TASC.SEC" > sizeof m->current)
        return false;
    snprintf(m->current, sizeof m->current, "%s/TASC.SEC", root);
    snprintf(m->backup, sizeof m->backup, "%s/TASC.BAK", root);
    snprintf(m->stage, sizeof m->stage, "%s/TASC.NEW", root);
    m->verify = verify;
    m->context = ctx;
    return true;
}

static FILE *verified(const MediaFile *m, const char *path, size_t *size, uint8_t tag[16])
{
    if (probe(path) != 1) return NULL;
    FILE *file = fopen(path, "rb");
    if (!file) return NULL;
    char header[sizeof magic - 1];
    if (fread(header, 1, sizeof header, file) == sizeof header &&
        !memcmp(header, magic, sizeof header) && !fseek(file, 0, SEEK_END)) {
        long n = ftell(file);
        if (n > OVERHEAD && n <= MAX_FILE && !fseek(file, n - 16, SEEK_SET) &&
            fread(tag, 1, 16, file) == 16 && !fseek(file, 0, SEEK_SET) &&
            m->verify(file, (size_t)n, m->context) && !ferror(file) && !fseek(file, 0, SEEK_SET)) {
            *size = (size_t)n;
            return file;
        }
    }
    fclose(file);
    return NULL;
}

bool media_file_open(MediaFile *m, const char *root, bool read_only, MediaFileVerify verify, void *ctx)
{
    if (!paths(m, root, verify, ctx)) return false;
    // A missing primary can be the gap between the two FAT renames. Never
    // silently revert an existing primary whose authentication failed.
    m->recovered = probe(m->current) == 0;
    m->reader = verified(m, m->recovered ? m->backup : m->current, &m->size, m->tag);
    m->read_only = read_only;
    m->active = m->reader != NULL;
    return m->active;
}

bool media_file_create(MediaFile *m, const char *root, MediaFileVerify verify, void *ctx)
{
    if (!paths(m, root, verify, ctx) || probe(m->current) || probe(m->backup) || probe(m->stage))
        return false;
    m->fresh = m->active = true;
    return true;
}

FILE *media_file_read(MediaFile *m)
{
    return m && m->active && m->reader && !fseek(m->reader, 0, SEEK_SET) ? m->reader : NULL;
}

size_t media_file_size(const MediaFile *m)
{
    return m && m->active ? m->size : 0;
}

// Confirm that this is still the authenticated revision we opened. An
// unplugged card or a replacement must not receive the old device's edits.
static bool unchanged(const MediaFile *m)
{
    if (m->fresh) return !probe(m->current) && !probe(m->backup);
    if (m->recovered && probe(m->current)) return false;
    uint8_t tag[16];
    size_t size;
    FILE *file = verified(m, m->recovered ? m->backup : m->current, &size, tag);
    return file && fclose(file) == 0 && size == m->size && !memcmp(tag, m->tag, sizeof tag);
}

static bool discard_stage(const MediaFile *m)
{
    int state = probe(m->stage);
    if (!state) return true;
    if (state < 0 || m->fresh) return false;
    FILE *file = fopen(m->stage, "rb");
    if (!file) return false;
    char header[sizeof magic - 1];
    size_t n = fread(header, 1, sizeof header, file);
    bool reserved = !ferror(file) && !memcmp(header, magic, n);
    return fclose(file) == 0 && reserved && unlink(m->stage) == 0;
}

FILE *media_file_begin(MediaFile *m)
{
    if (!m || !m->active || m->read_only || m->writer || !unchanged(m) || !discard_stage(m))
        return NULL;
    int fd = open(m->stage, O_WRONLY | O_CREAT | O_EXCL, 0600);
    if (fd < 0) return NULL;
    m->writer = fdopen(fd, "wb");
    if (!m->writer) {
        close(fd);
        unlink(m->stage);
    }
    return m->writer;
}

void media_file_abort(MediaFile *m)
{
    if (!m || !m->writer) return;
    fclose(m->writer);
    m->writer = NULL;
    if (unchanged(m)) unlink(m->stage);
}

void media_file_close(MediaFile *m)
{
    if (!m) return;
    media_file_abort(m);
    if (m->reader) fclose(m->reader);
    *m = (MediaFile){0};
}

static bool publish(MediaFile *m)
{
    if (!m->fresh && !m->recovered) {
        // Remove only a previous authenticated backup. Even if power fails
        // here, the old primary is still intact.
        if (probe(m->backup)) {
            uint8_t tag[16];
            size_t size;
            FILE *old = verified(m, m->backup, &size, tag);
            if (!old || fclose(old) || unlink(m->backup)) return false;
        }
        if (rename(m->current, m->backup)) return false;
    }
    // FAT rename does not replace an existing destination. No rollback by
    // deletion: after this point a missing primary always has the old backup
    // except during first provisioning, when no committed data exists yet.
    if (probe(m->current) || rename(m->stage, m->current)) return false;
    m->fresh = m->recovered = false;
    m->reader = verified(m, m->current, &m->size, m->tag);
    return m->reader != NULL;
}

bool media_file_commit(MediaFile *m)
{
    if (!m || !m->active || !m->writer) return false;
    FILE *writer = m->writer;
    m->writer = NULL;
    bool ok = !ferror(writer) && !fflush(writer) && !fsync(fileno(writer));
    if (fclose(writer)) ok = false;
    if (!ok || !unchanged(m)) return false;
    uint8_t tag[16];
    size_t size;
    FILE *next = verified(m, m->stage, &size, tag);
    if (!next || fclose(next)) return false;
    if (m->reader) {
        ok = fclose(m->reader) == 0;
        m->reader = NULL;
    }
    m->active = ok && publish(m) && m->size == size && !memcmp(tag, m->tag, sizeof tag);
    return m->active;
}
