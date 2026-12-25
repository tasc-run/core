// SPDX-License-Identifier: MPL-2.0
#include "cartridge.h"
#ifdef ESP_PLATFORM
#include "secure_store.h"
#include "media_volume.h"
#include "psa/crypto.h"
#endif
#include "core.h"
#include "organizer.h"
#include "organizer_record.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// The USB/UART monitor supplies an image, never an address or a local slot.
// Pin the same reviewed builds as the simulator. A digest sent by the media
// alone is not a trusted publisher identity.
enum { CALENDAR_APP, CLOCK_APP, TASKS_APP, NOTE_FILE, ORGANIZER_FILE, DATABASE_FILE, CONTACTS_FILE, FILES };
static const char *const names[FILES] = {"calendar", "clock", "tasks", "note", "organizer", "calculator", "contacts"};
static const char *const releases[] = {
    "4e46c296a69464e64d9a360086ac76f0f5b33b348e139048f5c4d874400b2dd6",
    "84a8d1ac77728a18c79fa6939db048923c522610903708b4bc0730140c0b40e0",
    "9c5a8cc4c7173e0e6d8639562728484fcc0637f64255a1936fc3987e25d4b211"
};
// Validate each reviewed SDK descriptor even before the app is installed.
static const uint8_t calculator_schema[sizeof(DbSchema)] =
    "SQL2\2\2\0\0\1\12\4history\0\1operator\0\3lhs\0\3rhs\0\3result\0\2\1\1stats\0\2completed";

static const uint8_t contacts_schema[sizeof(DbSchema)] =
    "SQL3\1\1\4\0\1\20\4people\0\3n0\0\3n1\0\3p0\0\3p1";

typedef struct {
    AppRecord record;
    uint8_t rows[];
} MountedDatabase;

typedef struct {
    unsigned flags, complete;
    bool mounted;
    uint8_t *apps[NOTE_FILE];
    size_t sizes[NOTE_FILE];
    char note[NOTE_BYTES + 1], local_note[NOTE_BYTES + 1];
    // Before mount this holds the validated incoming rows. While mounted it
    // holds the untouched local rows so eject cannot fail for lack of heap.
    uint8_t records[ORG_BYTES], prefs[ORG_PREFS];
    MountedDatabase *databases[FILES - DATABASE_FILE];
    uint8_t *image;
    unsigned file;
    size_t length, used;
    uint8_t *target, hash[PACKAGE_DIGEST];
} Media;
static Media *media;

unsigned cart_flags(void) { return media && media->mounted ? media->flags : 0; }

static void discard_media(void)
{
    for (unsigned i = 0; i < NOTE_FILE; ++i) free(media->apps[i]);
    for (unsigned i = DATABASE_FILE; i < FILES; i++) free(media->databases[i - DATABASE_FILE]);
    free(media->image);
    memset(media, 0, sizeof *media);
    free(media);
    media = NULL;
}

void cart_abort(void)
{
    if (!media || media->mounted) return;
#ifdef ESP_PLATFORM
    volume_close();
#endif
    discard_media();
}

AppRecord *cart_database(const char *id)
{
    if (!cart_flags()) return NULL;
    for (unsigned i = DATABASE_FILE; i < FILES; ++i) {
        MountedDatabase *db = media->databases[i - DATABASE_FILE];
        if (db && !strcmp(id, names[i])) return &db->record;
    }
    return NULL;
}

const uint8_t *cart_database_page(const AppRecord *db, unsigned page)
{
    if (!db || cart_database(db->id) != db || page >= db_pages(&db->database.schema)) return NULL;
    return ((const MountedDatabase *)db)->rows + page * DB_VIEW;
}

bool cart_database_trusted(const char *id, const uint8_t *pin)
{
    static const char *const packages[][2] = {
        { "becb262e36ae1a01056e12679fd1c0127140d6207a21473d1c3f87c337aaf3c0",
          "931d78ecda8ce42002b41dc7f756c962efad26753f4ed5a5d322bc10b4284365" },
        { "a5ba8130c1acebf583c6060c1baed701d253955cf91a0b4626bf5bdb6e7b4b75",
          "318250ce67abeecbf5b9c69566fa7944f8c9edd9fa6f2bc5bed71b7e9dd0504a" }
    };
    uint8_t reviewed[PACKAGE_DIGEST];
    for (unsigned i = DATABASE_FILE; i < FILES; ++i) {
        if (strcmp(id, names[i])) continue;
        for (unsigned j = 0; j < 2; ++j)
            if (package_hex(packages[i - DATABASE_FILE][j], reviewed, sizeof reviewed) &&
                !memcmp(reviewed, pin, sizeof reviewed)) return true;
    }
    return false;
}

static bool valid_contacts(const uint8_t *rows, unsigned pages)
{
    for (unsigned i = 0; i < pages * DB_VIEW; i += 32) {
        const uint8_t *name = rows + i, *phone = name + 16;
        if (!memcmp(name, (uint8_t[32]){0}, 32)) continue;
        unsigned n = 0, p = phone[0] == '+';
        while (n < 16 && name[n] >= 32 && name[n] <= 126) ++n;
        if (!n || name[0] == ' ' || name[n-1] == ' ' || (n == 1 && name[0] == '_')) return false;
        while (n < 16) if (name[n++]) return false;
        if (phone[p] < '0' || phone[p] > '9') return false;
        while (p < 16 && phone[p] >= '0' && phone[p] <= '9') ++p;
        while (p < 16) if (phone[p++]) return false;
    }
    return true;
}

bool cart_trusted(unsigned kind, const uint8_t *pin)
{
    uint8_t reviewed[PACKAGE_DIGEST];
    return kind >= 1 && kind <= NOTE_FILE &&
           package_hex(releases[kind - 1], reviewed, sizeof reviewed) && !memcmp(reviewed, pin, sizeof reviewed);
}

bool cart_package(unsigned kind, Package *package, uint8_t *pin)
{
    if (!(cart_flags() & CART_APPS) || kind < 1 || kind > NOTE_FILE) return false;
    unsigned i = kind - 1;
    return package_hex(releases[i], pin, PACKAGE_DIGEST) &&
           package_open(package, media->apps[i], media->sizes[i], names[i], pin);
}

static bool validate(void)
{
    unsigned i = media->file;
    if (i < NOTE_FILE) {
        Package package;
        return cart_trusted(i+1, media->hash) &&
               package_open(&package, media->target, media->length, names[i], media->hash) &&
               package.abi == ABI_EVENTS;
    }
    if (!package_matches(media->target, media->length, media->hash)) return false;
    if (i >= DATABASE_FILE) {
        MountedDatabase *db = media->databases[i - DATABASE_FILE];
        const DbSchema *schema = &db->record.database.schema;
        unsigned pages = db_pages(schema);
        if (!db_decode_pages(schema, db->rows, pages, media->image, media->length) ||
            (i == CONTACTS_FILE && !valid_contacts(db->rows, pages))) return false;
        // Recreate the canonical image in the same scratch buffer. Extra
        // schema objects, trailing bytes and alternate layouts never mount.
        memset(media->image, 0, DB_LIMIT + DB_PADDING);
        size_t size = db_encode_pages(schema, db->rows, pages, media->image);
        if (size != media->length || !package_matches(media->image, size, media->hash)) return false;
        db->record.database.length = size;
        memcpy(db->record.data, db->rows, DB_VIEW);
        free(media->image);
        media->image = NULL;
        return true;
    }
    if (i == NOTE_FILE) {
        // Use the selected Core's UTF-8/control-character validation.
        CoreState state;
        uint8_t draft[NOTE_BYTES + 1];
        return tasc_step(BOOT, &state, media->target, media->length, draft) == SHOW && state.storage;
    }
    for (unsigned n = 0; n < ORG_BYTES; n += ORG_RECORD) {
        const uint8_t *row = media->records + n;
        if (row[4] ? !org_valid_record(row) : memcmp(row, (uint8_t[ORG_RECORD]){0}, ORG_RECORD)) return false;
    }
    return true;
}

static const char *accept(void)
{
    if (media->used < media->length) return NULL;
    if (!validate()) return "Invalid cartridge file";
    media->complete |= 1u << media->file;
    media->target = NULL;
    return NULL;
}

static const char *file(char *args)
{
    char *id = strtok(args, " ");
    char *size = strtok(NULL, " ");
    char *hash = strtok(NULL, " ");
    if (media->target || !id || !size || strlen(size) > 5 || strspn(size, "0123456789") != strlen(size) ||
        !package_hex(hash, media->hash, PACKAGE_DIGEST) || strtok(NULL, " ")) return "Invalid cartridge transfer";
    unsigned i = 0;
    while (i < FILES && strcmp(names[i], id)) ++i;
    if (i == FILES || (media->complete & (1u << i))) return "Unknown or duplicate cartridge file";
    size_t n = strtoul(size, NULL, 10);
    if (i < NOTE_FILE) {
        if (!(media->flags & CART_APPS) || n < PACKAGE_V1_HEADER + PACKAGE_DIGEST + 8 || n > 16384 ||
            !cart_trusted(i + 1, media->hash)) return "Untrusted cartridge app";
        media->target = media->apps[i] = malloc(n);
        if (!media->target) return "Insufficient cartridge RAM";
        media->sizes[i] = n;
    } else if (i == NOTE_FILE) {
        if (!(media->flags & CART_NOTE) || n > NOTE_BYTES) return "Invalid cartridge note";
        media->target = (uint8_t *)media->note;
    } else if (i >= DATABASE_FILE) {
        if (!media->databases[i - DATABASE_FILE] || !n || n > DB_LIMIT || n % DB_BLOCK) return "Invalid cartridge database";
        media->target = media->image = calloc(1, DB_LIMIT + DB_PADDING);
        if (!media->target) return "Insufficient cartridge RAM";
    } else {
        if (!(media->flags & CART_ORGANIZER) || n != ORG_BYTES) return "Invalid cartridge records";
        media->target = media->records;
    }
    media->file = i;
    media->length = n;
    media->used = 0;
    return accept();
}

#ifdef ESP_PLATFORM
bool cart_load(unsigned index, const uint8_t *data, size_t size)
{
    if (!media || media->mounted || index >= FILES || !size) return index == NOTE_FILE && !size;
    uint8_t digest[PACKAGE_DIGEST];
    if (index < NOTE_FILE) {
        if (size < PACKAGE_DIGEST) return false;
        memcpy(digest, data + size - PACKAGE_DIGEST, PACKAGE_DIGEST);
    } else {
        size_t used;
        if (psa_hash_compute(PSA_ALG_SHA_256, data, size, digest, sizeof digest, &used) != PSA_SUCCESS ||
            used != sizeof digest) return false;
    }
    char args[128];
    int n = snprintf(args, sizeof args, "%s %zu ", names[index], size);
    if (n <= 0 || (size_t)n + 2 * PACKAGE_DIGEST >= sizeof args) return false;
    for (unsigned i = 0; i < PACKAGE_DIGEST; ++i) snprintf(args + n + 2*i, 3, "%02x", digest[i]);
    if (file(args) || !media->target) return false;
    memcpy(media->target, data, size);
    media->used = size;
    return accept() == NULL;
}
#endif

static const char *append(const char *data)
{
    size_t n = strlen(data) / 2;
    if (!media->target || !n || n > 384 || n > media->length - media->used ||
        !package_hex(data, media->target + media->used, n)) return "Invalid cartridge chunk";
    media->used += n;
    return accept();
}

static void swap_records(void)
{
    uint8_t *rows = org_records();
    for (unsigned i = 0; i < ORG_BYTES; ++i) {
        uint8_t byte = rows[i];
        rows[i] = media->records[i];
        media->records[i] = byte;
    }
}

// Persist only the device settings prefix. Keep the original grants in the
// NVS snapshot, and never write per-insertion permissions to either medium.
enum { CART_SETTING_BYTES = 8 };
bool cart_save_preferences(bool (*save)(const uint8_t *))
{
    if (!(cart_flags() & (CART_APPS | CART_ORGANIZER))) return save(org_preferences());
    if (!memcmp(media->prefs, org_preferences(), CART_SETTING_BYTES)) return true;
    uint8_t local[ORG_PREFS];
    memcpy(local, media->prefs, sizeof local);
    memcpy(local, org_preferences(), CART_SETTING_BYTES);
    if (!save(local)) return false;
    memcpy(media->prefs, local, CART_SETTING_BYTES);
    return true;
}

static void switch_media(bool mount, const char *current, char *restored)
{
    if (media->flags & CART_NOTE) {
        if (mount) strcpy(media->local_note, current);
        strcpy(restored, mount ? media->note : media->local_note);
    } else strcpy(restored, current ? current : "");
    if (media->flags & CART_ORGANIZER) swap_records();
    if (media->flags & (CART_APPS | CART_ORGANIZER)) {
        // Device settings are visible, but grants are per mount. Never
        // write a cartridge fingerprint or authorization to internal flash.
        if (mount) {
            memcpy(media->prefs, org_preferences(), ORG_PREFS);
            memset(org_preferences() + CART_SETTING_BYTES, 0, ORG_PREFS - CART_SETTING_BYTES);
        } else memcpy(org_preferences(), media->prefs, ORG_PREFS);
    }
    memset(org_mail(), 0, ORG_MAIL);
    memset(org_text(), 0, 80);
    org_reset(1);
    if (mount && (media->flags & CART_ORGANIZER) && (media->flags & CART_READ_ONLY)) org_read_only();
    media->mounted = mount;
    if (!mount) discard_media();
}

const char *cart_command(char *command, bool trusted_notes, const char *current, char *restored)
{
    if (cart_flags()) {
        if (strcmp(command, "eject")) return "Cartridge mounted";
        bool released = true;
#ifdef ESP_PLATFORM
        if (volume_active()) released = volume_close();
#endif
        switch_media(false, current, restored);
        return released ? NULL : "Cartridge detached. Power off before removal";
    }
    if (!strcmp(command, "abort")) {
        cart_abort();
        return NULL;
    }
    if (!strncmp(command, "begin ", 6)) {
        cart_abort();
        const char *s = command + 6;
        if (!*s || strlen(s) > 3 || strspn(s, "0123456789") != strlen(s)) return "Invalid cartridge flags";
        unsigned flags = strtoul(s, NULL, 10);
        const unsigned sources = CART_APPS | CART_NOTE | CART_ORGANIZER | CART_DATABASE | CART_CONTACTS;
        // Only a trusted protected monitor may bind a protected medium. Never
        // degrade a protected device to an unencrypted cartridge on an older host.
#ifdef ESP_PLATFORM
        if (!!(flags & CART_PROTECTED) != secure_store_enabled()) return "Cartridge protection mismatch";
#else
        if (flags & CART_PROTECTED) return "Unsupported cartridge protection";
#endif
        if ((flags & ~(sources | CART_READ_ONLY | CART_PROTECTED)) || !(flags & sources)) return "Invalid cartridge flags";
        media = calloc(1, sizeof *media);
        if (!media) return "Insufficient cartridge RAM";
        media->flags = flags;
        for (unsigned i = DATABASE_FILE; i < FILES; ++i) {
            if (!(flags & (i == CONTACTS_FILE ? CART_CONTACTS : CART_DATABASE))) continue;
            unsigned pages = i == CONTACTS_FILE ? DB_IMAGE_PAGES : 1;
            MountedDatabase *db = calloc(1, sizeof *db + pages * DB_VIEW);
            if (!db) { cart_abort(); return "Insufficient cartridge RAM"; }
            media->databases[i - DATABASE_FILE] = db;
            strcpy(db->record.id, names[i]);
            db->record.format = RECORD_SQLITE;
            db->record.grants = DATA_READ;
            memcpy(&db->record.database.schema, i == CONTACTS_FILE ? contacts_schema : calculator_schema, sizeof(DbSchema));
        }
        return NULL;
    }
    if (!media) return "No cartridge transfer";
    const char *error = NULL;
#ifdef ESP_PLATFORM
    if ((media->flags & CART_PROTECTED) && strcmp(command, "mount")) {
        error = volume_command(command, media->flags);
    } else if ((media->flags & CART_PROTECTED) && !volume_active()) error = "Unlock cartridge first";
    else
#endif
    if (!strncmp(command, "file ", 5)) error = file(command + 5);
    else if (!strncmp(command, "data ", 5)) error = append(command + 5);
    else if (!strcmp(command, "mount")) {
        unsigned required = (media->flags & CART_APPS ? (1u << NOTE_FILE) - 1 : 0) |
                            (media->flags & CART_ORGANIZER ? 1u << ORGANIZER_FILE : 0);
        if (media->target || (media->complete & required) != required) error = "Incomplete cartridge";
        else if ((media->flags & CART_NOTE) && (!current || !trusted_notes)) error = "Bundled Notes required";
        else switch_media(true, current, restored);
    } else error = "Unknown cartridge command";
    if (error) cart_abort();
    return error;
}

// Each write is a complete replacement, consumed by the monitor before
// returning a successful frame. Never emit portable bytes in status reports.
static bool emit(const char *id, const uint8_t *data, size_t size)
{
#ifdef ESP_PLATFORM
    if (cart_flags() & CART_PROTECTED) return volume_save(id, data, size);
#endif
    static const char digits[] = "0123456789abcdef";
    printf("CART WRITE %s ", id);
    if (!size) putchar('-');
    while (size) {
        char chunk[128];
        size_t n = size > sizeof chunk / 2 ? sizeof chunk / 2 : size;
        for (size_t i = 0; i < n; ++i) {
            chunk[2*i] = digits[data[i] >> 4];
            chunk[2*i+1] = digits[data[i] & 15];
        }
        fwrite(chunk, 2, n, stdout);
        data += n;
        size -= n;
    }
    putchar('\n');
    return true;
}

void cart_read_note(char *text) { strcpy(text, media->note); }

bool cart_save_database(AppRecord *db, unsigned page, const uint8_t *rows)
{
    if ((cart_flags() & CART_READ_ONLY) || !cart_database_page(db, page)) return false;
    if (!strcmp(db->id, "contacts") && !valid_contacts(rows, 1)) return false;
    uint8_t *image = calloc(1, DB_LIMIT + DB_PADDING);
    if (!image) return false;
    uint8_t *all = ((MountedDatabase *)db)->rows;
    uint8_t *target = all + page * DB_VIEW;
    uint8_t previous[DB_VIEW];
    memcpy(previous, target, DB_VIEW);
    memcpy(target, rows, DB_VIEW);
    const DbSchema *schema = &db->database.schema;
    size_t size = db_encode_pages(schema, all, db_pages(schema), image);
    if (size && !emit(db->id, image, size)) size = 0;
    if (size) {
        db->database.length = size;
        if (!page) memcpy(db->data, rows, DB_VIEW);
    } else memcpy(target, previous, DB_VIEW);
    free(image);
    return size != 0;
}

bool cart_save_note(const char *text)
{
    if (!(cart_flags() & CART_NOTE) || (cart_flags() & CART_READ_ONLY) || strlen(text) > NOTE_BYTES) return false;
    if (!emit("note", (const uint8_t *)text, strlen(text))) return false;
    strcpy(media->note, text);
    return true;
}

bool cart_save_records(void)
{
    if (!(cart_flags() & CART_ORGANIZER) || (cart_flags() & CART_READ_ONLY)) return false;
    return emit("organizer", org_records(), ORG_BYTES);
}
