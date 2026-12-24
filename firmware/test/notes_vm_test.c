// SPDX-License-Identifier: MPL-2.0
#include "core.h"
#include "notes_vm.h"
#include "trusted.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

static bool fail_read, fail_write;
static char stored[NOTE_BYTES + 1] = "Caffè";
static unsigned commits;
static bool fail_hash, fail_policy;
static uint8_t grants[] = {NOTES_ALL, NOTES_ALL};

// Inject the digest verifier's result. The real PSA implementation runs in QEMU.
bool package_matches(const uint8_t *data, size_t size, const uint8_t *pin)
{
    assert(!memcmp(data + size, pin, PACKAGE_DIGEST));
    return !fail_hash;
}

static unsigned slot(const char *id, const uint8_t *pin)
{
    static const uint8_t pins[][PACKAGE_DIGEST] = {RUST_PIN, GO_PIN};
    unsigned index = !strcmp(id, "notes-go");
    assert(index || !strcmp(id, "notes-rust"));
    assert(!memcmp(pin, pins[index], PACKAGE_DIGEST));
    return index;
}

static uint8_t get_policy(const char *id, const uint8_t *pin)
{
    return grants[slot(id, pin)];
}

static bool persist(const char *id, const uint8_t *pin, uint8_t access)
{
    if (fail_policy) return false;
    grants[slot(id, pin)] = access;
    return true;
}

static void check_package(void)
{
    extern const uint8_t _binary_rust_tasc_start[], _binary_rust_tasc_end[];
    const uint8_t pin[] = RUST_PIN;
    const size_t size = _binary_rust_tasc_end - _binary_rust_tasc_start;
    uint8_t bytes[size];
    memcpy(bytes, _binary_rust_tasc_start, size);
    Package pkg;
    assert(package_open(&pkg, bytes, size, "notes-rust", pin));
    assert(pkg.requested == NOTES_ALL && pkg.revision == 1);
    assert(!package_open(&pkg, bytes, size, "notes-go", pin));
    assert(!package_open(&pkg, bytes, size - 1, "notes-rust", pin));
    assert(!package_open(&pkg, bytes, 0, "notes-rust", pin));
    const size_t offsets[] = {0, 4, 5, 6, 7, 8, 16, 47, 48, size - 1};
    for (unsigned i = 0; i < sizeof offsets / sizeof offsets[0]; i++) {
        bytes[offsets[i]] ^= 0x80;
        assert(!package_open(&pkg, bytes, size, "notes-rust", pin));
        bytes[offsets[i]] ^= 0x80;
    }
    bytes[12] = 0;
    assert(!package_open(&pkg, bytes, size, "notes-rust", pin));
    assert(!package_grants(&pkg, 0) && !package_grants(&pkg, NOTES_WRITE));
    assert(!package_grants(&pkg, 0xff));
    assert(package_grants(&pkg, NOTES_READ) == NOTES_READ);
    pkg.requested = NOTES_READ;
    assert(package_grants(&pkg, NOTES_ALL) == NOTES_READ);
}

static bool read_note(char *text)
{
    if (fail_read) return false;
    strcpy(text, stored);
    return true;
}

static bool write_note(const char *text)
{
    if (fail_write) return false;
    ++commits;
    strcpy(stored, text);
    return true;
}

int main(void)
{
    char text[NOTE_BYTES + 1];
    check_package();
    const NotesStorage drivers = {read_note, write_note, get_policy, persist};
    fail_hash = true;
    assert(!notes_start(&drivers));
    fail_hash = false;
    assert(notes_start(&drivers));
    assert(notes_load(text) && !strcmp(text, stored));
    fail_hash = true;
    assert(!notes_app("go", text));
    fail_hash = false;
    grants[1] = 0;
    assert(!notes_app("go", text));
    grants[1] = NOTES_ALL;
    assert(notes_set_access(false) && !notes_can_write());
    assert(!notes_save("forbidden") && !notes_save("") && !commits);
    assert(notes_app("go", text) && notes_can_write());
    assert(notes_app("rust", text) && !notes_can_write());
    fail_policy = true;
    assert(!notes_set_access(true) && !notes_can_write());
    fail_policy = false;
    assert(notes_set_access(true) && notes_can_write());
    assert(notes_load(text) && !strcmp(text, "Caffè"));
    puts("PASS package framing, denied activation, restricted writes and grant failure");

    // A candidate must restore the exact current note before replacing the VM.
    for (unsigned i = 0; i < 2; i++) {
        const char *next = i == 0 ? "go" : "rust";
        fail_read = true;
        assert(!notes_app(next, text));
        assert(!notes_load(text));
        fail_read = false;
        assert(!notes_app(next, "unexpected"));
        assert(notes_load(text) && !strcmp(text, stored));
        assert(!notes_save("\t") && !notes_save("\xc0\x80"));
        assert(commits == i);
        fail_write = true;
        assert(!notes_save("not committed"));
        fail_write = false;
        assert(!strcmp(stored, text));
        assert(notes_save(i == 0 ? "Nuova nota\n☀" : ""));
        assert(commits == i + 1);
        assert(notes_load(text) && !strcmp(text, stored));
        assert(notes_app(next, text));
    }
    assert(!*stored);
    puts("PASS embedded Wasm adapter: failed switches, malformed bytes, commit failures and recovery");
}
