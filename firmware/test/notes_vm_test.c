// SPDX-License-Identifier: MPL-2.0
#include "core.h"
#include "capabilities.h"
#include "app_manager.h"
#include "cartridge.h"
#include "event_vm.h"
#include "trusted.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

int org_offset(unsigned minute) { (void)minute; return 0; }
int org_world(unsigned index, unsigned minute) { (void)index; (void)minute; return 0; }
static uint8_t persisted[ORG_PREFS];
static unsigned settings_writes;
static bool fail_settings;

static bool store_settings(const uint8_t *prefs)
{
    if (fail_settings) return false;
    ++settings_writes;
    memcpy(persisted, prefs, sizeof persisted);
    return true;
}
int org_commit(unsigned preferences)
{
    return preferences ? cart_save_preferences(store_settings) : cart_save_records();
}

static bool fail_read, fail_write;
static char stored[NOTE_BYTES + 1] = "Caffè";
static unsigned commits, record_writes;
static bool fail_hash, fail_policy;
static uint8_t grants[] = {NOTES_ALL, NOTES_ALL};
static uint8_t flash[APP_COUNT * 2 * BANK_SIZE];
static AppRecord records[APP_COUNT];
static bool fail_record, fail_chunk;
extern const uint8_t _binary_rust_tasc_start[], _binary_rust_tasc_end[];

static bool get_record(unsigned i, AppRecord *record, bool *found)
{
    assert(i < APP_COUNT);
    *found = records[i].format != 0;
    if (*found) *record = records[i];
    return true;
}

static bool put_record(unsigned i, const AppRecord *record)
{
    assert(i < APP_COUNT);
    if (fail_record) return false;
    ++record_writes;
    records[i] = *record;
    return true;
}

static bool erase_bank(size_t offset, size_t size)
{
    assert(size == BANK_SIZE && offset % BANK_SIZE == 0 && offset <= sizeof flash - size);
    memset(flash + offset, 0xff, size);
    return true;
}

static bool write_chunk(size_t offset, const uint8_t *bytes, size_t size)
{
    assert(size && size <= 384 && offset <= sizeof flash - size);
    if (fail_chunk) return false;
    for (size_t i = 0; i < size; i++) assert(flash[offset + i] == 0xff);
    memcpy(flash + offset, bytes, size);
    return true;
}

static bool read_chunk(size_t offset, uint8_t *bytes, size_t size)
{
    assert(offset <= sizeof flash - size);
    memcpy(bytes, flash + offset, size);
    return true;
}

static bool stage_rows(unsigned slot, const AppRecord *prior, DbRef *ref, unsigned page, const uint8_t *rows)
{
    (void)prior;
    assert(!page);
    uint8_t buffer[DB_LIMIT + DB_PADDING] = {0}, loaded[DB_VIEW];
    assert(slot < APP_COUNT);
    ref->length = db_encode(&ref->schema, rows, buffer);
    ref->bank = ref->bank == 1 ? 2 : 1;
    return ref->length && db_decode(&ref->schema, loaded, buffer, ref->length) &&
           !memcmp(rows, loaded, sizeof loaded);
}

static const AppStore store = {read_chunk, get_record, put_record, erase_bank, write_chunk, NULL, stage_rows};

// Inject the digest verifier's result. The real PSA implementation runs in QEMU.
bool package_matches(const uint8_t *data, size_t size, const uint8_t *pin)
{
    // Cartridge records and notes are raw files with no package trailer.
    if (!memcmp(pin, (uint8_t[PACKAGE_DIGEST]){0}, PACKAGE_DIGEST)) return !fail_hash;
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
    const uint8_t pin[] = RUST_PIN;
    const size_t size = _binary_rust_tasc_end - _binary_rust_tasc_start;
    uint8_t bytes[size];
    memcpy(bytes, _binary_rust_tasc_start, size);
    Package pkg;
    assert(package_open(&pkg, bytes, size, "notes-rust", pin));
    assert(pkg.requested == NOTES_ALL && pkg.revision == 1);
    assert(pkg.abi == ABI_NOTES);
    assert(!package_open(&pkg, bytes, size, "notes-go", pin));
    assert(!package_open(&pkg, bytes, size - 1, "notes-rust", pin));
    assert(!package_open(&pkg, bytes, 0, "notes-rust", pin));
    assert(pkg.required == (FEATURE_DISPLAY | FEATURE_STORAGE));
    assert(pkg.optional == (FEATURE_KEYBOARD | FEATURE_TOUCH));
    bytes[48] = FEATURE_STORAGE;
    assert(!package_open(&pkg, bytes, size, "notes-rust", pin));
    bytes[48] = FEATURE_DISPLAY;
    assert(!package_open(&pkg, bytes, size, "notes-rust", pin));
    bytes[48] = FEATURE_DISPLAY | FEATURE_STORAGE;
    bytes[52] |= FEATURE_STORAGE;
    assert(!package_open(&pkg, bytes, size, "notes-rust", pin));
    bytes[52] &= ~FEATURE_STORAGE;
    const size_t offsets[] = {0, 4, 5, 6, 7, 8, 16, 47, 51, 55, 56, size - 1};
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
    if (cart_flags() & CART_NOTE) { cart_read_note(text); return true; }
    if (fail_read) return false;
    strcpy(text, stored);
    return true;
}

static bool write_note(const char *text)
{
    if (cart_flags() & CART_NOTE) return cart_save_note(text);
    if (fail_write) return false;
    ++commits;
    strcpy(stored, text);
    return true;
}

static void upload(const uint8_t *bytes, size_t size, const char *id, bool update)
{
    char command[5 + 2 * 384 + 1], restored[NOTE_BYTES + 1];
    int n = sprintf(command, "%s %s %zu ", update ? "update" : "install", id, size);
    for (size_t i = size - PACKAGE_DIGEST; i < size; ++i)
        n += sprintf(command + n, "%02x", bytes[i]);
    assert(!manager_command(command, stored, restored));
    for (size_t pos = 0; pos < size;) {
        n = sprintf(command, "data ");
        for (unsigned i = 0; i < 384 && pos < size; ++i)
            n += sprintf(command + n, "%02x", bytes[pos++]);
        assert(!manager_command(command, stored, restored));
        if (fail_chunk) break;
    }
}

static void stage(unsigned revision)
{
    size_t size = _binary_rust_tasc_end - _binary_rust_tasc_start;
    uint8_t bytes[size];
    memcpy(bytes, _binary_rust_tasc_start, size);
    // The test verifier checks the supplied pin. Keep it distinct per revision.
    bytes[12] = revision;
    bytes[size - 1] = revision;
    upload(bytes, size, "notes-rust", revision > 1);
}

static void timer_frame(uint32_t seconds, uint32_t preset, bool running, bool writable)
{
    uint32_t left, duration;
    bool active, writes;
    assert(event_info(&left, &duration, &active, &writes));
    assert(left == seconds && duration == preset && active == running && writes == writable);
}

static size_t read_timer(const char *file, uint8_t *bytes)
{
    FILE *f = fopen(file, "rb");
    assert(f);
    size_t size = fread(bytes, 1, APP_BYTES, f);
    assert(size >= PACKAGE_V1_HEADER + 8 + PACKAGE_DIGEST && feof(f));
    fclose(f);
    return size;
}

static void cart_file(const char *name, const uint8_t *bytes, size_t size, bool app)
{
    char command[11 + 384 * 2], ignored[NOTE_BYTES + 1];
    int n = sprintf(command, "cart file %s %zu ", name, size);
    for (unsigned i = 0; i < PACKAGE_DIGEST; ++i)
        n += sprintf(command+n, "%02x", app ? bytes[size-PACKAGE_DIGEST+i] : 0);
    assert(!manager_command(command, stored, ignored));
    for (size_t pos = 0; pos < size;) {
        n = sprintf(command, "cart data ");
        for (unsigned i = 0; i < 384 && pos < size; ++i)
            n += sprintf(command+n, "%02x", bytes[pos++]);
        assert(!manager_command(command, stored, ignored));
    }
}

static void check_cartridge(const NotesStorage *drivers)
{
    static uint8_t bytes[APP_BYTES];
    char text[NOTE_BYTES + 1], restored[NOTE_BYTES + 1];
    assert(manager_start(drivers, &store, text) && manager_available());
    unsigned writes = record_writes;
    uint8_t rows[ORG_BYTES] = {0};
    rows[4] = 3; rows[5] = 255;
    strcpy((char *)rows+8, "Device task");
    memcpy(org_records(), rows, sizeof rows);
    org_preferences()[8] = 7;
    assert(org_reset(1));
    assert(!manager_command("cart begin 7", text, restored));
    assert(!manager_command("cart mount", text, restored) && !cart_flags());
    assert(!manager_command("cart begin 2", text, restored));
    cart_file("note", (const uint8_t *)"\xc0\x80", 2, false);
    assert(!manager_command("cart mount", text, restored) && !cart_flags());
    assert(!manager_command("cart begin 4", text, restored));
    rows[7] = 1; // An undated task cannot recur.
    cart_file("organizer", rows, sizeof rows, false);
    assert(!manager_command("cart mount", text, restored) && !cart_flags());
    rows[7] = 0;
    assert(!manager_command("cart begin 2", text, restored));
    fail_hash = true;
    cart_file("note", (const uint8_t *)"bad", 3, false);
    fail_hash = false;
    assert(!manager_command("cart mount", text, restored) && !cart_flags());
    assert(!manager_command("cart begin 7", text, restored));
    static const char *names[] = {"calendar","clock","tasks"};
    for (unsigned i = 0; i < 3; ++i) {
        char file[96];
        sprintf(file, "../examples/%s/dist/%s.tasc", names[i], names[i]);
        size_t n = read_timer(file, bytes);
        cart_file(names[i], bytes, n, true);
    }
    cart_file("note", (const uint8_t *)"Work", 4, false);
    cart_file("organizer", (uint8_t[ORG_BYTES]){0}, ORG_BYTES, false);
    assert(manager_command("cart mount", text, restored) && cart_flags() == 7);
    assert(!strcmp(restored, "Work") && !org_count() && !org_preferences()[8]);
    assert(!manager_command("remove notes-rust", restored, text));
    assert(!notes_app("go", restored) && !notes_set_access(false));
    assert(notes_save("Cartridge") && notes_load(text) && !strcmp(text, "Cartridge"));
    org_time(30500000, 1);
    assert(!org_due());
    for (unsigned kind = 1; kind <= 3; ++kind) {
        org_open(kind);
        assert(org_page() == ORG_CONSENT);
        org_action(3);
        assert(org_page() == ORG_APP && !org_count());
    }
    assert(!settings_writes);
    org_open(5);
    fail_settings = true;
    org_action(3); // Rejected language change must not change the ejection snapshot.
    assert(!org_language() && !settings_writes);
    fail_settings = false;
    org_action(3);
    assert(org_language() && settings_writes == 1 && persisted[0] == 1);
    assert(persisted[8] == 7 && !memcmp(persisted + 9, (uint8_t[ORG_PREFS-9]){0}, ORG_PREFS-9));
    assert(manager_command("cart eject", text, restored) && !cart_flags());
    assert(!memcmp(org_preferences(), persisted, sizeof persisted));
    assert(!strcmp(restored, stored) && !strcmp(stored, "Caffè"));
    assert(org_count() == 1 && !memcmp(org_records(), rows, sizeof rows) && org_preferences()[8] == 7);
    assert(org_dispatch(0, org_mail()) < 0);
    assert(!manager_command("cart begin 14", restored, text));
    cart_file("organizer", (uint8_t[ORG_BYTES]){0}, ORG_BYTES, false);
    assert(manager_command("cart mount", restored, text) && !*text && !notes_can_write());
    assert(!notes_save("forbidden") && !cart_save_records() && !org_count());
    assert(org_language() && !org_preferences()[8]);
    assert(!manager_command("cart begin 1", text, restored) && cart_flags() == 14);
    assert(manager_command("cart eject", text, restored) && notes_can_write());
    assert(!strcmp(restored, stored) && !commits && record_writes == writes);
    assert(!event_open() && manager_available());

    // A data-only cartridge is also usable by an explicitly installed release.
    size_t n = read_timer("../examples/calendar/dist/calendar.tasc", bytes);
    upload(bytes, n, "calendar", false);
    assert(manager_command("commit", stored, text));
    assert(manager_command("cart begin 4", text, restored)); // Recover the VM heap before transfer.
    assert(!manager_command("cart abort", restored, text));
    assert(manager_command("launch calendar", stored, text));
    assert(manager_command("cart begin 12", text, restored));
    cart_file("organizer", (uint8_t[ORG_BYTES]){0}, ORG_BYTES, false);
    assert(manager_command("cart mount", stored, text));
    org_time(30500000, 1);
    org_open(1);
    assert(org_page() == ORG_CONSENT && !org_count());
    org_action(3);
    assert(org_page() == ORG_APP && org_preferences()[8] == 1);
    assert(manager_command("cart eject", text, restored) && org_count() == 1);
    assert(manager_command("launch calendar", stored, text));
    assert(manager_command("remove calendar", stored, text));
    puts("PASS volatile cartridge packages, grants, validation, read-only media and local restoration");
}

static void check_events(const NotesStorage *drivers)
{
    static uint8_t bytes[APP_BYTES];
    char text[NOTE_BYTES + 1] = {0};
    assert(manager_start(drivers, &store, text) && manager_available());
    assert(!event_open() && !event_access(true) && !event_action(EVENT_TOGGLE, 0));
    size_t size = read_timer("apps/timer.tasc", bytes);
    Package package;
    assert(package_open(&package, bytes, size, "timer", bytes + size - PACKAGE_DIGEST));
    assert(package.abi == ABI_EVENTS);
    assert(!vm_prepare(&package, NOTES_ALL, stored, text));
    assert(!event_action(0, 0));
    EventFrame frame;
    package.required &= ~FEATURE_TIMER;
    bool pressure = true;
    Vm *restricted = event_vm_new(&package, 0, NULL, &frame, 0, NULL, &pressure);
    assert(!pressure);
    assert(restricted && !event_vm_step(restricted, EVENT_TICK, 1, frame.state, &frame));
    assert(!event_vm_step(restricted, EVENT_TOGGLE, 0, frame.state, &frame));
    vm_free(restricted);
    device_configure(QEMU_READY, FEATURE_ALL & ~FEATURE_TIMER);
    upload(bytes, size, "timer", false);
    assert(!manager_command("commit", stored, text) && !event_selected() && !event_open());
    device_configure(QEMU_READY, FEATURE_ALL);
    upload(bytes, size, "timer", false);
    assert(manager_command("commit", stored, text) && event_selected() && !strcmp(text, stored));
    timer_frame(1500, 1500, false, false);
    assert(event_action(EVENT_PREV, 0) && event_open());
    timer_frame(900, 900, false, false);
    assert(notes_can_write() && !records[2].state);
    assert(manager_start(drivers, &store, text) && !event_selected() && event_open());
    timer_frame(1500, 1500, false, false);
    assert(event_access(true) && event_action(EVENT_PREV, 0) && event_action(EVENT_TOGGLE, 0));
    unsigned before = record_writes;
    assert(event_access(true) && !event_action(7, 0));
    assert(event_action(EVENT_TICK, 11) && event_action(EVENT_TICK, 7));
    assert(record_writes == before && event_action(EVENT_SUSPEND, 0));
    timer_frame(882, 900, false, true);
    assert(record_writes == before + 1 && manager_start(drivers, &store, text));
    assert(!event_action(EVENT_TOGGLE, 0) && manager_command("launch timer", stored, text));
    assert(event_selected() && !strcmp(text, stored));
    timer_frame(882, 900, false, true);

    // Same module, different ID and policy. Its grant and data must not leak.
    memcpy(bytes + 16, "other", 5);
    bytes[6] = DATA_READ;
    upload(bytes, size, "other", false);
    assert(manager_command("commit", stored, text) && !event_access(true));
    timer_frame(1500, 1500, false, false);
    assert(event_action(EVENT_NEXT, 0) && !records[3].state);
    assert(manager_command("launch timer", stored, text));
    timer_frame(882, 900, false, true);
    assert(manager_command("remove other", stored, text));
    assert(!event_selected() && event_open());
    timer_frame(882, 900, false, true);

    // An ABI switch cannot expose the note to a guest or vice versa.
    size = read_timer("apps/timer-go.tasc", bytes);
    bytes[5] = ABI_NOTES;
    upload(bytes, size, "timer", true);
    assert(!manager_command("commit", stored, text));
    timer_frame(882, 900, false, true);
    bytes[5] = ABI_EVENTS;
    upload(bytes, size, "timer", true);
    assert(manager_command("commit", stored, text) && event_selected());
    timer_frame(882, 900, false, false);
    assert(event_access(true) && event_action(EVENT_TOGGLE, 0) && event_action(EVENT_TICK, 1000));
    timer_frame(0, 900, false, true);
    assert(manager_start(drivers, &store, text) && event_open());
    timer_frame(0, 900, false, true);
    fail_record = true;
    assert(!event_action(EVENT_RESET, 0) && !event_access(true));
    timer_frame(0, 900, false, false);
    fail_record = false;
    assert(manager_start(drivers, &store, text) && event_open());
    timer_frame(0, 900, false, true);
    assert(manager_command("remove timer", stored, text) && !event_open() && !records[2].state);
    assert(!strcmp(stored, "Caffè") && !commits && notes_can_write());
    puts("PASS event packages, timers, grant reset, private checkpoints and Notes isolation");
}

static void check_protected_update(void)
{
    static uint8_t bytes[APP_BYTES];
    char text[NOTE_BYTES + 1] = {0};
    size_t size = read_timer("../examples/secure-note/dist/secure-note.tasc", bytes);
    upload(bytes, size, "secure-note", false);
    assert(!manager_command("commit", stored, text));
    device_configure(QEMU_READY | FEATURE_STORAGE_PROTECTED, FEATURE_ALL);
    upload(bytes, size, "secure-note", false);
    assert(manager_command("commit", stored, text) && event_access(true));
    assert(event_input("key-83") && !strcmp(event_widgets()->value, "Staged"));
    size = read_timer("../examples/secure-note/dist/secure-note-go.tasc", bytes);
    const uint8_t high = bytes[50];
    bytes[50] &= ~(FEATURE_STORAGE_PROTECTED >> 16);
    upload(bytes, size, "secure-note", true);
    assert(!manager_command("commit", stored, text));
    assert(event_input("key-82") && !strcmp(event_widgets()->value, "Present"));
    bytes[50] = high;
    upload(bytes, size, "secure-note", true);
    assert(manager_command("commit", stored, text));
    assert(event_input("key-82") && !strcmp(event_widgets()->value, "Present"));
    assert(manager_command("remove secure-note", stored, text));
    device_configure(QEMU_READY, FEATURE_ALL);
    puts("PASS mandatory protected storage, downgrade refusal and Rust to Go secret update");
}

static void check_portable_history(void)
{
    char text[NOTE_BYTES + 1];
    AppRecord local = records[2];
    unsigned writes = record_writes;
    assert(local.grants == DATA_ALL && cart_database_trusted(local.id, local.pin));
    assert(manager_command("cart begin 16", stored, text));
    assert(manager_command("cart mount", stored, text));
    assert(!manager_command("remove calculator", stored, text));
    assert(!manager_command("launch notes-go", stored, text));
    assert(manager_command("launch calculator", stored, text));
    AppRecord *db = cart_database("calculator");
    assert(db && db->grants == DATA_READ && !db->database.length && !cart_database("contacts"));
    assert(!memcmp(&db->database.schema, &local.database.schema, sizeof(DbSchema)));
    assert(event_input("older") && !strcmp(event_widgets()->caption, "No history"));
    assert(event_access(true) && db->database.length && db->grants == DATA_ALL);
    assert(event_input("key-56") && event_input("key-43") && event_input("key-51") && event_input("key-61"));
    assert(!strcmp(event_widgets()->value, "11") && event_access(false) && db->grants == DATA_READ);
    static uint8_t image[DB_LIMIT + DB_PADDING];
    size_t length = db_encode(&db->database.schema, db->data, image);
    assert(length == db->database.length);
    assert(manager_command("cart eject", stored, text));
    assert(!cart_database("calculator") && event_open());
    assert(event_input("older") && !strcmp(event_widgets()->caption, "6 * 7"));

    assert(manager_command("cart begin 24", stored, text));
    cart_file("calculator", image, length, false);
    assert(manager_command("cart mount", stored, text) && event_open());
    assert(!event_access(true) && !event_input("erase-history"));
    assert(event_input("key-53") && event_input("key-43") && event_input("key-56") && event_input("key-61"));
    assert(!strcmp(event_widgets()->value, "13"));
    assert(event_input("older") && !strcmp(event_widgets()->caption, "8 + 3"));
    assert(manager_command("cart eject", stored, text));

    assert(!manager_command("cart begin 16", stored, text));
    image[63] ^= 1; // Wrong user_version, even with a matching file checksum.
    cart_file("calculator", image, length, false);
    assert(!manager_command("cart mount", stored, text) && !cart_flags());
    assert(record_writes == writes && !memcmp(&local, &records[2], sizeof local));
    assert(event_open() && event_input("older") && !strcmp(event_widgets()->value, "42"));
    assert(event_input("newer"));
    puts("PASS portable SQLite, consent, read-only calculations, schema checks and local restoration");
}

static void check_portable_contacts(void)
{
    static uint8_t bytes[APP_BYTES], image[DB_LIMIT + DB_PADDING];
    uint8_t rows[4 * DB_VIEW] = {0};
    char text[NOTE_BYTES + 1];
    size_t size = read_timer("../examples/contacts/dist/contacts.tasc", bytes);
    upload(bytes, size, "contacts", false);
    assert(manager_command("commit", stored, text));
    AppRecord local[2] = {records[2], records[3]};
    assert(cart_database_trusted("contacts", local[1].pin));
    assert(!cart_database_trusted("calculator", local[1].pin));
    assert(!cart_database_trusted("contacts", local[0].pin));
    unsigned writes = record_writes;

    assert(manager_command("cart begin 32", stored, text));
    assert(manager_command("cart mount", stored, text) && event_open());
    assert(!strcmp(event_widgets()->caption, "No contacts") && !event_input("key-78"));
    assert(!manager_command("launch calculator", stored, text));
    DbSchema schema = cart_database("contacts")->database.schema;
    assert(manager_command("cart eject", stored, text));
    for (unsigned i = 0; i < 16; ++i) {
        sprintf((char *)rows + 32*i, "Person %u", i);
        sprintf((char *)rows + 32*i + 16, "+123%u", i);
    }
    uint8_t *last = rows + 63*32;
    memcpy(last, "Last", 4);
    memcpy(last + 16, "+900", 4);
    size_t length = db_encode_pages(&schema, rows, 4, image);
    assert(length && !manager_command("cart begin 48", stored, text));
    cart_file("contacts", image, length, false);
    assert(manager_command("cart mount", stored, text));
    assert(manager_command("launch calculator", stored, text) && event_access(true));
    AppRecord *calculator = cart_database("calculator");
    AppRecord before = *calculator;
    assert(manager_command("launch contacts", stored, text));
    AppRecord *contacts = cart_database("contacts");
    assert(contacts->grants == DATA_READ && !event_input("key-68") && !event_input("key-69"));
    assert(event_input("key-60") && !strcmp(event_widgets()->caption, "#64 Last"));
    assert(!cart_database_page(contacts, 4) && !cart_database_page(calculator, 1));
    assert(event_access(true) && event_input("key-69") && event_input("key-75"));
    assert(event_input("paste-31") && event_input("key-75"));
    assert(!strcmp(event_widgets()->value, "+9001"));
    last[20] = '1';
    assert(event_input("key-78") && event_input("paste-416461") && event_input("key-75"));
    assert(event_input("paste-313233") && event_input("key-75"));
    assert(!strcmp(event_widgets()->caption, "#17 Ada"));
    assert(!memcmp(cart_database_page(contacts, 1), "Ada", 4));
    assert(event_input("key-68") && event_input("key-75"));
    assert(!memcmp(&before, calculator, sizeof before));
    assert(manager_command("launch calculator", stored, text) && calculator->grants == DATA_ALL);
    assert(manager_command("launch contacts", stored, text) && contacts->grants == DATA_ALL);
    for (unsigned page = 0; page < 4; ++page)
        assert(!memcmp(cart_database_page(contacts, page), rows + page * DB_VIEW, DB_VIEW));
    memset(image, 0, sizeof image);
    length = db_encode_pages(&schema, cart_database_page(contacts, 0), 4, image);
    assert(length && length == contacts->database.length);
    assert(manager_command("cart eject", stored, text));
    assert(record_writes == writes && !memcmp(local, records + 2, sizeof local));

    size = read_timer("../examples/contacts/dist/contacts-go.tasc", bytes);
    upload(bytes, size, "contacts", true);
    assert(manager_command("commit", stored, text));
    assert(manager_command("cart begin 40", stored, text));
    cart_file("contacts", image, length, false);
    assert(manager_command("cart mount", stored, text) && event_open());
    assert(!event_access(true) && !event_input("key-78"));
    assert(event_input("key-60") && !strcmp(event_widgets()->value, "+9001"));
    assert(!event_input("key-69") && !event_input("key-68"));
    assert(!memcmp(cart_database_page(cart_database("contacts"), 0), rows, sizeof rows));
    assert(manager_command("cart eject", stored, text));
    assert(manager_command("launch contacts", stored, text));
    assert(!strcmp(event_widgets()->caption, "No contacts"));
    // A canonical, correctly checksummed SQLite image can still hide an
    // invalid field after NUL, including on the very last logical page.
    last[8] = 'x';
    memset(image, 0, sizeof image);
    length = db_encode_pages(&schema, rows, 4, image);
    assert(length && manager_command("cart begin 32", stored, text));
    cart_file("contacts", image, length, false);
    assert(!manager_command("cart mount", stored, text) && !cart_flags());
    assert(manager_command("remove contacts", stored, text));
    puts("PASS portable Contacts Rust/Go, four pages, private grants, read-only and malformed fields");
}

static void check_widgets(const NotesStorage *drivers)
{
    static uint8_t bytes[APP_BYTES];
    char text[NOTE_BYTES + 1];
    size_t size = read_timer("../examples/calculator/dist/calculator.tasc", bytes);
    upload(bytes, size, "calculator", false);
    assert(manager_command("commit", stored, text) && event_widgets());
    assert(records[2].format == RECORD_PRIVATE && records[2].grants == DATA_READ);
    assert(!event_input("paste") && !event_input("paste-") && !event_input("paste-0a"));
    assert(!event_input("paste-7f") && !event_input("paste-31ff") && !event_input("paste-333"));
    unsigned before = record_writes;
    assert(event_input("key-54") && event_input("key-42") && event_input("key-55") && event_input("key-61"));
    assert(!strcmp(event_widgets()->value, "42") && record_writes == before);
    assert(event_access(true) && record_writes == ++before);
    assert(records[2].format == RECORD_SQLITE && records[2].database.length);
    assert(event_input("copy") && event_input("key-67") && event_input("paste"));
    assert(!strcmp(event_widgets()->value, "42"));
    assert(event_input("paste-2d312c35") && !strcmp(event_widgets()->value, "-1.5"));
    assert(event_input("older") && !strcmp(event_widgets()->caption, "6 * 7"));
    assert(event_input("newer") && !strcmp(event_widgets()->value, "-1.5"));
    assert(event_input("older") && event_input("recall") && !strcmp(event_widgets()->value, "42"));
    assert(record_writes == before);
    check_portable_history();
    check_portable_contacts();
    assert(manager_command("launch calculator", stored, text));

    size = read_timer("../examples/calculator/dist/calculator-go.tasc", bytes);
    upload(bytes, size, "calculator", true);
    assert(manager_command("commit", stored, text) && records[2].grants == DATA_READ);
    assert(event_input("older") && !strcmp(event_widgets()->caption, "6 * 7"));
    assert(event_input("erase-history") && event_input("older") && !strcmp(event_widgets()->caption, "No history"));
    assert(manager_start(drivers, &store, text) && event_open() && !event_input("paste"));
    assert(event_input("older") && !strcmp(event_widgets()->value, "42"));
    assert(event_access(true));
    fail_record = true;
    assert(!event_input("erase-history") && !event_access(true));
    fail_record = false;
    assert(manager_start(drivers, &store, text) && event_open());
    assert(event_input("older") && !strcmp(event_widgets()->value, "42"));
    assert(manager_command("remove calculator", stored, text));
    assert(!memcmp(records[2].data, (uint8_t[EVENT_DATA_BYTES]){0}, EVENT_DATA_BYTES));
    assert(!manager_command("cart begin 16", stored, text));
    assert(manager_command("cart mount", stored, text));
    assert(!manager_command("launch calculator", stored, text));
    assert(manager_command("cart eject", stored, text));
    bytes[size-1] ^= 1; // Same app ID, unreviewed digest.
    upload(bytes, size, "calculator", false);
    assert(manager_command("commit", stored, text));
    assert(manager_command("cart begin 16", stored, text));
    assert(manager_command("cart mount", stored, text));
    assert(!manager_command("launch calculator", stored, text) && !event_open());
    assert(manager_command("cart eject", stored, text));
    assert(manager_command("remove calculator", stored, text));
    bytes[size-1] ^= 1;
    upload(bytes, size, "calculator", false);
    assert(manager_command("commit", stored, text) && event_input("older"));
    assert(!strcmp(event_widgets()->caption, "No history"));
    assert(manager_command("remove calculator", stored, text));
    assert(!strcmp(stored, "Caffè") && !commits && notes_can_write());
    puts("PASS private history, volatile clipboard, update, consent, failure recovery and slot reuse");
}

static void check_without_notes(const NotesStorage *drivers)
{
    uint8_t bytes[APP_BYTES];
    char text[NOTE_BYTES + 1] = "stale";
    assert(!manager_available());
    size_t size = read_timer("apps/timer.tasc", bytes);
    upload(bytes, size, "timer", false);
    assert(manager_command("commit", NULL, text) && event_selected() && !*text);
    assert(!manager_available() && event_access(true) && event_action(EVENT_NEXT, 0));
    assert(manager_start(drivers, &store, text) && !manager_available() && event_open());
    timer_frame(2700, 2700, false, true);
    assert(!notes_can_write() && !notes_save("forbidden") && !strcmp(stored, "preserved"));
    // Neither damaged grant bits nor a different record schema may expose state.
    records[0].grants = 0xff;
    assert(manager_start(drivers, &store, text) && !event_open());
    records[0].grants = DATA_ALL;
    records[0].format = 1;
    assert(manager_start(drivers, &store, text) && !event_open());
    assert(manager_command("remove timer", NULL, text) && !*text);
    upload(bytes, size, "timer", false);
    assert(manager_command("commit", NULL, text) && !*text);
    timer_frame(1500, 1500, false, false);
    assert(manager_command("remove timer", NULL, text) && !event_open());
    puts("PASS standalone event lifecycle, invalid records, reinstall and no Notes access");
}

static void check_manager(const NotesStorage *drivers)
{
    char text[NOTE_BYTES + 1];
    assert(notes_save("preserved"));
    assert(manager_command("remove notes-rust", stored, text));
    assert(manager_command("remove notes-go", stored, text));
    assert(manager_start(drivers, &store, text) && !manager_available());
    assert(notes_load(text) && !*text && !notes_save("forbidden"));

    stage(1);
    assert(manager_command("commit", stored, text) && !strcmp(text, "preserved"));
    assert(records[0].bank == 1 && !notes_can_write());
    assert(notes_set_access(true));
    AppRecord original = records[0];

    fail_chunk = true;
    stage(2);
    fail_chunk = false;
    assert(!manager_command("commit", stored, text));
    stage(2); // Power loss after the last chunk but before the record switch.
    assert(manager_start(drivers, &store, text) && notes_can_write());
    assert(!manager_command("commit", stored, text));
    assert(!memcmp(&original, &records[0], sizeof original));

    stage(2);
    fail_record = true;
    assert(!manager_command("commit", stored, text));
    fail_record = false;
    assert(!notes_can_write() && !notes_app("rust", stored));
    assert(!manager_command("remove notes-rust", stored, text));
    assert(!memcmp(&original, &records[0], sizeof original));
    assert(manager_start(drivers, &store, text) && notes_can_write());
    assert(notes_load(text) && !strcmp(text, "preserved"));

    stage(2);
    assert(manager_command("commit", stored, text));
    assert(records[0].bank == 2 && !notes_can_write());
    assert(manager_start(drivers, &store, text) && manager_available() && !notes_can_write());
    assert(notes_load(text) && !strcmp(text, "preserved"));
    flash[BANK_SIZE] ^= 1;
    assert(manager_start(drivers, &store, text) && !manager_available());
    assert(!manager_command("launch notes-rust", stored, text));
    assert(manager_command("remove notes-rust", stored, text));
    assert(records[0].bank == 0);
    puts("PASS app install, interrupted update, failed writes, bank recovery and permission reset");
}

int main(void)
{
    char text[NOTE_BYTES + 1];
    check_package();
    const NotesStorage drivers = {read_note, write_note, get_policy, persist};
    device_configure(QEMU_READY, FEATURE_ALL & ~FEATURE_DISPLAY);
    assert(manager_start(&drivers, &store, text) && !manager_available());
    assert(!manager_command("launch notes-rust", stored, text));
    assert(!notes_app("go", stored));
    device_configure(QEMU_READY, FEATURE_ALL);
    check_cartridge(&drivers);
    check_events(&drivers);
    check_protected_update();
    check_widgets(&drivers);
    fail_hash = true;
    assert(manager_start(&drivers, &store, text) && !manager_available());
    fail_hash = false;
    assert(manager_start(&drivers, &store, text) && manager_available());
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
    assert(!notes_app("go", text));
    assert(manager_start(&drivers, &store, text) && !notes_can_write());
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
    check_manager(&drivers);
    check_without_notes(&drivers);
}
