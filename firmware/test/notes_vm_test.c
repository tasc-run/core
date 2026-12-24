// SPDX-License-Identifier: MPL-2.0
#include "core.h"
#include "notes_vm.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

static bool fail_read, fail_write;
static char stored[NOTE_BYTES + 1] = "Caffè";
static unsigned commits;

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
    assert(notes_start(read_note, write_note));
    assert(notes_load(text) && !strcmp(text, stored));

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
