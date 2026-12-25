// SPDX-License-Identifier: MPL-2.0
#include "app_manager.h"
#include "cartridge.h"
#include "core.h"
#include "capabilities.h"
#include "event_vm.h"
#include "trusted.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

extern const uint8_t _binary_rust_tasc_start[], _binary_rust_tasc_end[];
extern const uint8_t _binary_go_tasc_start[], _binary_go_tasc_end[];

typedef struct {
    AppRecord record;
    uint32_t revision;
    uint32_t required, optional;
    uint8_t requested, abi;
} App;

static App apps[APP_COUNT];
static const NotesStorage *storage;
static const AppStore *store;
static int running = -1;
static uint8_t *running_bytes;
static bool uncertain;
static bool selected_event;
static uint8_t clipboard[EVENT_CLIP_BYTES];

static Vm *portable;

// Keep the event guest separate from the Notes VM and its shared text.
static struct {
    int slot;
    Vm *vm;
    uint8_t *bytes;
    EventFrame frame;
} guest = {.slot = -1};

static struct {
    int slot;
    size_t received, offset;
    AppRecord record;
} upload = {.slot = -1};

static bool identifier(const char *id)
{
    if (!id || id[0] < 'a' || id[0] > 'z') return false;
    size_t i = 1;
    for (; id[i]; ++i) {
        char c = id[i];
        if (i >= 32 || !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
                         (c == '-' && id[i - 1] != '-'))) return false;
    }
    return id[i - 1] != '-';
}

static int find(const char *id)
{
    for (int i = 0; i < APP_COUNT; ++i)
        if (apps[i].record.id[0] && !strcmp(apps[i].record.id, id)) return i;
    return -1;
}

static size_t offset(int slot, unsigned bank)
{
    return (2 * slot + bank - 1) * BANK_SIZE;
}

// wasm3 borrows the module for the lifetime of its VM. Read each candidate
// directly from flash, since a prior QEMU mapping can still show erased bytes.
static bool open_package(int slot, App *app, Package *package, uint8_t **owned)
{
    static const uint8_t pins[][PACKAGE_DIGEST] = {RUST_PIN, GO_PIN};
    AppRecord *r = &app->record;
    const uint8_t *bytes;
    *owned = NULL;
    if (r->bank) {
        if (!r->length || r->length > APP_BYTES || r->id[32] || !identifier(r->id)) return false;
        bytes = *owned = malloc(r->length);
        if (!bytes || !store->read(offset(slot, r->bank), *owned, r->length)) goto invalid;
    } else {
        if (slot > 1) return false;
        bytes = slot ? _binary_go_tasc_start : _binary_rust_tasc_start;
        r->length = (slot ? _binary_go_tasc_end : _binary_rust_tasc_end) - bytes;
        strcpy(r->id, slot ? "notes-go" : "notes-rust");
        memcpy(r->pin, pins[slot], PACKAGE_DIGEST);
    }
    if (!package_open(package, bytes, r->length, r->id, r->pin)) goto invalid;
    app->revision = package->revision;
    app->required = package->required;
    app->optional = package->optional;
    app->requested = package->requested;
    app->abi = package->abi;
    return true;
invalid:
    free(*owned);
    *owned = NULL;
    return false;
}

static Vm *prepare(int slot, const char *current, char *restored, uint8_t **owned)
{
    if (apps[slot].abi != ABI_NOTES) return NULL;
    const AppRecord *r = &apps[slot].record;
    Package package;
    if (!open_package(slot, &apps[slot], &package, owned)) return NULL;
    uint8_t grants = r->bank ? r->grants : storage->policy(r->id, r->pin);
    Vm *vm = vm_prepare(&package, grants, current, restored);
    if (!vm) {
        free(*owned);
        *owned = NULL;
    }
    return vm;
}

static void activate(int slot, Vm *vm, uint8_t *owned)
{
    vm_select(vm);
    free(running_bytes);
    running_bytes = owned;
    running = slot;
}

static void activate_event(int slot, Vm *vm, uint8_t *bytes, EventFrame frame)
{
    vm_free(guest.vm);
    free(guest.bytes);
    guest.slot = slot;
    guest.vm = vm;
    guest.bytes = bytes;
    guest.frame = frame;
}

// The slot comes from the launcher, never from a guest argument. Keep the
// committed page zero in the existing record for relaunch and legacy upgrades.
static bool read_page(unsigned slot, unsigned page, uint8_t *rows)
{
    if (slot >= APP_COUNT) return false;
    const AppRecord *record = &apps[slot].record;
    const AppRecord *database = cart_database(record->id);
    if (database) {
        const uint8_t *source = cart_database_page(database, page);
        if (!source) return false;
        memcpy(rows, source, DB_VIEW);
        return true;
    }
    if (!page) memcpy(rows, record->data, DB_VIEW);
    else if (record->format != RECORD_SQLITE || db_pages(&record->database.schema) == 1)
        memset(rows, 0, DB_VIEW);
    else return store->page && store->page(slot, &record->database, page, rows);
    return true;
}

static bool compatible_database(const AppRecord *record, const Vm *vm)
{
    if (record->format != RECORD_SQLITE) return true;
    const DbSchema *schema = event_vm_schema(vm);
    return schema && db_compatible(&record->database.schema, schema);
}

// Only one foreground service VM fits beside Notes. Keep the durable
// bank selected until its replacement has passed every check. A failed
// replacement can reload that bank; no volatile guest gets its permissions.
static int release_foreground(const Package *next)
{
    // A small event replacement can retain the previous volatile session.
    // Larger modules also require compiled code space beside their 64 KiB page.
    enum { SMALL_MODULE = 12 * 1024 };
    if (guest.slot < 0 || (!service_kind(guest.vm) && next->size <= SMALL_MODULE)) return -1;
    int previous = guest.slot;
    activate_event(-1, NULL, NULL, (EventFrame){0});
    return previous;
}

static Vm *prepare_event(const Package *package, const AppRecord *record, EventFrame *frame,
                         int slot, int *previous)
{
    *previous = release_foreground(package);
    bool pressure;
    Vm *vm = event_vm_new(package, record->state, record->data, frame, slot, read_page, &pressure);
    // Even a small upgrade may lack a contiguous Wasm page after many launches.
    // Retry once on allocator failure only. A malformed guest should leave the
    // current editor intact. The durable selector stays unchanged until commit.
    if (!vm && pressure && guest.slot >= 0) {
        *previous = guest.slot;
        activate_event(-1, NULL, NULL, (EventFrame){0});
        vm = event_vm_new(package, record->state, record->data, frame, slot, read_page, &pressure);
    }
    return vm;
}

static void close_portable(void)
{
    vm_free(portable);
    portable = NULL;
}

static bool launch_event(int slot)
{
    App *app = &apps[slot];
    AppRecord *database = cart_database(app->record.id);
    if (uncertain || app->abi != ABI_EVENTS || device_missing(app->required) ||
        (database && !cart_database_trusted(app->record.id, app->record.pin)) ||
        !(app->record.grants & DATA_READ)) return false;
    if (guest.slot == slot) return true;
    close_portable();
    Package package;
    uint8_t *owned;
    if (!open_package(slot, app, &package, &owned)) return false;
    int previous;
    EventFrame frame;
    const AppRecord *record = database ? database : &app->record;
    Vm *vm = prepare_event(&package, record, &frame, slot, &previous);
    if (!vm || !compatible_database(record, vm) ||
        (database && memcmp(event_vm_schema(vm), &database->database.schema, sizeof(DbSchema)))) {
        vm_free(vm);
        free(owned);
        if (previous >= 0) launch_event(previous);
        return false;
    }
    activate_event(slot, vm, owned, frame);
    return true;
}

unsigned manager_service(void) { return service_kind(guest.vm); }

int org_launch(unsigned kind, uint8_t *pin)
{
    static const char *names[] = {"calendar", "clock", "tasks"};
    if (uncertain) return 0;
    // A generic launcher may encounter a locally installed service first.
    // Re-resolve it by category when the owner chose the cartridge source.
    if (kind == 6 && (cart_flags() & CART_APPS)) kind = service_kind(guest.vm);
    if (kind >= 1 && kind <= 3) {
        if (cart_flags() & CART_APPS) {
            // The interpreter borrows a verified package until switch/eject.
            // No installed slot or AppRecord is created for this guest.
            close_portable();
            activate_event(-1, NULL, NULL, (EventFrame){0});
            Package package;
            if (!cart_package(kind, &package, pin) || device_missing(package.required)) return 0;
            EventFrame frame;
            bool pressure;
            portable = event_vm_new(&package, 0, NULL, &frame, APP_COUNT, NULL, &pressure);
            if (service_kind(portable) != kind) { close_portable(); return 0; }
            return (int)kind;
        }
        int slot = find(names[kind-1]);
        if (slot < 0 || !launch_event(slot)) return 0;
    }
    if (guest.slot < 0 || uncertain || !service_kind(guest.vm)) return 0;
    if ((cart_flags() & CART_ORGANIZER) &&
        !cart_trusted(service_kind(guest.vm), apps[guest.slot].record.pin)) return 0;
    memcpy(pin, apps[guest.slot].record.pin, PACKAGE_DIGEST);
    return (int)service_kind(guest.vm);
}

int org_dispatch(unsigned action, uint8_t *mail)
{
    return uncertain ? -1 : service_step(portable ? portable : guest.vm, action, mail);
}

bool event_selected(void)
{
    return selected_event;
}

bool event_open(void)
{
    bool portable_db = cart_flags() & (CART_DATABASE | CART_CONTACTS);
    if (guest.slot >= 0 && (!portable_db || cart_database(apps[guest.slot].record.id)))
        return launch_event(guest.slot);
    for (int i = 0; i < APP_COUNT; ++i)
        if ((!portable_db || cart_database(apps[i].record.id)) && launch_event(i)) return true;
    return false;
}

static bool launch(int slot, const char *current, char *restored)
{
    if (slot < 0 || !apps[slot].revision) return false;
    if (slot == running) {
        if (restored) strcpy(restored, current);
        return true;
    }
    uint8_t *owned;
    Vm *candidate = prepare(slot, current, restored, &owned);
    if (!candidate) return false;
    activate(slot, candidate, owned);
    return true;
}

bool manager_start(const NotesStorage *drivers, const AppStore *backend, char *restored)
{
    storage = drivers;
    store = backend;
    vm_storage(drivers);
    activate(-1, NULL, NULL);
    activate_event(-1, NULL, NULL, (EventFrame){0});
    selected_event = false;
    upload.slot = -1;
    uncertain = false;
    memset(clipboard, 0, sizeof clipboard);
    memset(apps, 0, sizeof apps);
    for (int i = 0; i < APP_COUNT; ++i) {
        App app = {0};
        bool found = false;
        if (!store->get(i, &app.record, &found)) return false;
        if (found) {
            if (!app.record.format || app.record.format > RECORD_SQLITE || app.record.bank > 2) return false;
            if (!app.record.bank) continue;
            if (app.record.id[32] || !identifier(app.record.id)) return false;
        } else if (i > 1) continue;
        Package package;
        uint8_t *owned;
        if (!open_package(i, &app, &package, &owned)) {
            printf("Invalid package in slot %d\n", i);
            // A read failure must never turn a committed bank into free space.
            // Keep the ID visible for explicit removal, without allowing launch.
            if (!found) continue;
        } else if (found && ((app.record.format >= RECORD_PRIVATE ? ABI_EVENTS : app.record.format) != package.abi ||
                            (app.record.format == RECORD_SQLITE && !app.record.database.bank) ||
                            !package_grants(&package, app.record.grants))) {
            // A mismatched storage schema cannot authorize a different ABI.
            app.revision = app.abi = 0;
        }
        free(owned);
        if (find(app.record.id) >= 0) return false;
        apps[i] = app;
    }
    // A non-bootable package must not prevent recovery via the manager.
    int preferred = find("notes-rust");
    if (launch(preferred, NULL, restored)) return true;
    for (int i = 0; i < APP_COUNT; ++i)
        if (i != preferred && apps[i].revision && launch(i, NULL, restored)) return true;
    restored[0] = 0;
    // Distinguish an unavailable store from an empty or incompatible catalog.
    char check[NOTE_BYTES + 1];
    return storage->read(check);
}

bool manager_available(void)
{
    return running >= 0;
}

static bool commit(int slot, const AppRecord *record)
{
    // If readback is uncertain, never reuse either bank before a fresh boot.
    if (uncertain || !store->put(slot, record)) {
        uncertain = true;
        if (running >= 0) vm_grant(NOTES_READ);
        return false;
    }
    return true;
}

static bool event_writable(void)
{
    if (uncertain || guest.slot < 0) return false;
    const App *app = &apps[guest.slot];
    const AppRecord *database = cart_database(app->record.id);
    return ((database ? database : &app->record)->grants & app->requested & DATA_WRITE) != 0;
}

static bool checkpoint(App *app, uint32_t state, uint8_t grants)
{
    const uint8_t *data = event_vm_data(guest.vm);
    AppRecord *database = cart_database(app->record.id);
    if (database) {
        // Never stage a device bank, persist grants or advance local state.
        // The guest can only reach the database bound to its verified ID.
        if (cart_flags() & CART_READ_ONLY) return false;
        if ((!database->database.length || event_vm_dirty(guest.vm, database->data)) &&
            !cart_save_database(database, event_vm_page(guest.vm), data)) {
            event_vm_restore_rows(guest.vm, database->data);
            return false;
        }
        event_vm_saved(guest.vm);
        database->state = state;
        database->grants = grants;
        return true;
    }
    const bool dirty = event_vm_dirty(guest.vm, app->record.data);
    if (app->record.grants == grants && app->record.state == state && !dirty) return true;
    AppRecord changed = app->record;
    changed.grants = grants;
    changed.state = state;
    if (data) {
        const DbSchema *schema = event_vm_schema(guest.vm);
        if (schema) {
            // The new package starts read-only. Only the owner's first write grant
            // may publish an upgraded schema, even when the row bytes are unchanged.
            if (changed.format != RECORD_SQLITE ||
                memcmp(&changed.database.schema, schema, sizeof *schema) ||
                dirty) {
                changed.database.schema = *schema;
                bool staged = store->stage_page && store->stage_page(guest.slot, &app->record,
                                   &changed.database, event_vm_page(guest.vm), data);
                if (!staged) {
                    // The VM has already consumed the action. Never commit that
                    // tentative state on an unrelated key after an I/O failure.
                    uncertain = true;
                    return false;
                }
            }
            changed.format = RECORD_SQLITE;
        } else changed.format = RECORD_PRIVATE;
        if (!event_vm_page(guest.vm)) memcpy(changed.data, data, sizeof changed.data);
    }
    if (!commit(guest.slot, &changed)) return false;
    app->record = changed;
    event_vm_saved(guest.vm);
    return true;
}

bool event_access(bool write)
{
    if (guest.slot < 0 || uncertain) return false;
    App *app = &apps[guest.slot];
    if (device_missing(app->required) || (write && !(app->requested & DATA_WRITE))) return false;
    if (write == event_writable()) return true;
    if (write) return checkpoint(app, guest.frame.state, DATA_ALL);
    AppRecord *database = cart_database(app->record.id);
    if (database) {
        database->grants = DATA_READ;
        return true;
    }
    AppRecord changed = app->record;
    changed.grants = DATA_READ;
    if (!commit(guest.slot, &changed)) return false;
    app->record = changed;
    return true;
}

bool event_action(unsigned event, unsigned value)
{
    if (!guest.vm || !event || uncertain) return false;
    App *app = &apps[guest.slot];
    AppRecord *database = cart_database(app->record.id);
    const bool read_only = database && (cart_flags() & CART_READ_ONLY);
    bool locked_contacts = database && !strcmp(database->id, "contacts") && !event_writable();
    if (locked_contacts && event == EVENT_KEY && (value == 'N' || value == 'E' || value == 'D')) return false;
    if (read_only && event == EVENT_ERASE_HISTORY) return false;
    EventFrame next;
    bool ok = event_vm_step(guest.vm, event, value, guest.frame.state, &next);
    if (locked_contacts && event_vm_dirty(guest.vm, database->data)) ok = false;
    if (read_only || locked_contacts) event_vm_restore_rows(guest.vm, database->data);
    if (!ok) return false;
    if (guest.frame.page.layout.count) {
        if (memcmp(&next.page.layout, &guest.frame.page.layout, sizeof(WidgetLayout))) return false;
        next.page.focus = guest.frame.page.focus;
    }
    // Tick in memory. Persist on user actions, suspension and completion only.
    if (event_writable() && (event != EVENT_TICK || !next.running) &&
        !checkpoint(app, next.state, DATA_ALL)) return false;
    guest.frame = next;
    return true;
}

const WidgetPage *event_widgets(void)
{
    return guest.slot >= 0 && guest.frame.page.layout.count ? &guest.frame.page : NULL;
}

// Only an explicit user command transfers text between the private guest page
// and the volatile device clipboard. Never include it in status or checkpoints.
static bool exchange_clipboard(const char *line)
{
    uint8_t *buffer = event_vm_clipboard(guest.vm);
    if (!buffer) return false;
    bool copy = !strcmp(line, "copy");
    memset(buffer, 0, EVENT_CLIP_BYTES);
    if (copy) memset(clipboard, 0, sizeof clipboard);
    else if (!strcmp(line, "paste")) {
        if (!clipboard[0]) return false;
        memcpy(buffer, clipboard, sizeof clipboard);
    } else {
        size_t n = strlen(line + 6) / 2;
        if (!n || n >= EVENT_CLIP_BYTES || !package_hex(line + 6, buffer, n)) goto invalid;
        for (size_t i = 0; i < n; ++i)
            if (buffer[i] < 32 || buffer[i] > 126) goto invalid;
    }
    if (!event_action(copy ? EVENT_COPY : EVENT_PASTE, 0)) goto invalid;
    if (copy) {
        size_t n = 0;
        while (n < EVENT_CLIP_BYTES && buffer[n]) {
            if (buffer[n] < 32 || buffer[n] > 126) goto invalid;
            n++;
        }
        if (!n || n == EVENT_CLIP_BYTES) goto invalid;
        for (size_t i = n; i < EVENT_CLIP_BYTES; ++i)
            if (buffer[i]) goto invalid;
        memcpy(clipboard, buffer, n);
        printf("CLIP ");
        for (size_t i = 0; i < n; ++i) printf("%02x", clipboard[i]);
        putchar('\n');
    }
    memset(buffer, 0, EVENT_CLIP_BYTES);
    return true;
invalid:
    memset(buffer, 0, EVENT_CLIP_BYTES);
    return false;
}

bool event_input(const char *line)
{
    if (!event_widgets() || device_missing(apps[guest.slot].required)) return false;
    if (!strcmp(line, "older")) return event_action(EVENT_OLDER, 0);
    if (!strcmp(line, "newer")) return event_action(EVENT_NEWER, 0);
    if (!strcmp(line, "recall")) return event_action(EVENT_RECALL, 0);
    if (!strcmp(line, "erase-history")) return event_action(EVENT_ERASE_HISTORY, 0);
    if (!strcmp(line, "copy") || !strcmp(line, "paste") || !strncmp(line, "paste-", 6))
        return exchange_clipboard(line);
    WidgetPage *page = &guest.frame.page;
    const WidgetLayout *grid = &page->layout;
    unsigned width = grid->columns, pos = page->focus;
    unsigned col = pos % width, row = pos - col;
    if (!strcmp(line, "left")) pos = row + (col + width - 1) % width;
    else if (!strcmp(line, "right")) pos = row + (col + 1) % width;
    else if (!strcmp(line, "up")) pos = (pos + grid->count - width) % grid->count;
    else if (!strcmp(line, "down")) pos = (pos + width) % grid->count;
    else {
        if (!strncmp(line, "key-", 4)) {
            unsigned code = 0;
            for (const char *p = line + 4; *p; ++p) {
                if (*p < '0' || *p > '9' || p - line >= 7) return false;
                code = code * 10 + *p - '0';
            }
            for (pos = 0; pos < grid->count && grid->keys[pos].action != code; ++pos) {}
            if (pos == grid->count) return false;
        } else if (strcmp(line, "open")) return false;
        if (!event_action(EVENT_KEY, grid->keys[pos].action)) return false;
    }
    page->focus = (uint8_t)pos;
    return true;
}

bool event_info(uint32_t *remaining, uint32_t *duration, bool *running_now, bool *writable)
{
    if (guest.slot < 0 || device_missing(apps[guest.slot].required)) return false;
    *remaining = guest.frame.remaining;
    *duration = guest.frame.duration;
    *running_now = guest.frame.running;
    *writable = event_writable();
    return true;
}

void event_report(void)
{
    uint32_t remaining, duration;
    bool running_now, writable;
    if (!event_info(&remaining, &duration, &running_now, &writable)) puts("NO EVENT");
    else if (event_widgets()) {
        const WidgetPage *page = event_widgets();
        printf("WIDGET %s %u %u %s ", apps[guest.slot].record.id, page->focus, page->layout.columns,
               writable ? "write" : "read");
        for (unsigned i = 0; i < page->layout.count; ++i) printf("%02x", page->layout.keys[i].action);
        const char *fields[] = {page->layout.title, page->value, page->caption};
        for (unsigned i = 0; i < 3; ++i) {
            putchar(' ');
            if (!*fields[i]) putchar('-');
            for (const char *s = fields[i]; *s; s++) printf("%02x", (unsigned char)*s);
        }
        putchar('\n');
    }
    else printf("EVENT %s %lu %lu %u %s\n", apps[guest.slot].record.id,
                (unsigned long)remaining, (unsigned long)duration, (unsigned)running_now,
                writable ? "write" : "read");
}

bool notes_set_access(bool writable)
{
    if (running < 0 || uncertain || (cart_flags() & CART_NOTE)) return false;
    App *app = &apps[running];
    uint8_t policy = writable ? NOTES_ALL : NOTES_READ;
    if ((app->requested & policy) != policy) return false;
    vm_grant(NOTES_READ);
    AppRecord changed = app->record;
    changed.grants = policy;
    if (changed.bank) {
        if (!commit(running, &changed)) return false;
        app->record = changed;
    } else if (!storage->persist(changed.id, changed.pin, policy)) {
        uncertain = true;
        return false;
    }
    vm_grant(policy);
    return true;
}

bool notes_app(const char *name, const char *current)
{
    if (*name) {
        if (uncertain || (cart_flags() & CART_NOTE)) return false;
        char restored[NOTE_BYTES + 1];
        const char *id = !strcmp(name, "rust") ? "notes-rust" : !strcmp(name, "go") ? "notes-go" : NULL;
        if (!id || !launch(find(id), current, restored)) return false;
    }
    if (running < 0) puts("NO APP");
    else vm_report(apps[running].record.id);
    for (int i = 0; i < APP_COUNT; ++i) {
        const App *app = &apps[i];
        if (app->revision) printf("INSTALLED %s %lu %s%s %s %08lx %08lx\n", app->record.id,
            (unsigned long)app->revision, app->abi == ABI_EVENTS ? "data-" : "",
            app->requested & NOTES_WRITE ? "read,write" : "read",
            app->record.bank ? "local" : "bundled",
            (unsigned long)app->required, (unsigned long)app->optional);
        else if (app->record.id[0]) printf("INSTALLED %s 0 invalid local 00000000 00000000\n", app->record.id);
    }
    return true;
}

static const char *begin(char *args, bool update)
{
    upload.slot = -1;
    char *id = strtok(args, " ");
    char *size = strtok(NULL, " ");
    char *digest = strtok(NULL, " ");
    AppRecord record = {.format = 1, .grants = NOTES_READ};
    if (!identifier(id) || !size || strlen(size) > 5 || strspn(size, "0123456789") != strlen(size) ||
        !package_hex(digest, record.pin, sizeof record.pin) || strtok(NULL, " ")) return "Invalid transfer";
    record.length = strtoul(size, NULL, 10);
    if (record.length < PACKAGE_HEADER + 8 + PACKAGE_DIGEST || record.length > APP_BYTES)
        return "Invalid package size";
    int slot = find(id);
    if (update && slot < 0) return "App not installed";
    if (update && !apps[slot].revision) return "Remove the unreadable app before reinstalling";
    if (!update && slot >= 0) return "App already installed";
    if (!update) {
        for (int i = 0; i < APP_COUNT; ++i) {
            if (!apps[i].record.id[0]) { slot = i; break; }
        }
        if (slot < 0) return "App storage full";
    }
    strcpy(record.id, id);
    record.bank = apps[slot].record.bank == 1 ? 2 : 1;
    upload.offset = offset(slot, record.bank);
    if (!store->erase(upload.offset, BANK_SIZE)) return "App storage erase failed";
    upload.slot = slot;
    upload.received = 0;
    upload.record = record;
    return NULL;
}

static const char *append(const char *encoded)
{
    uint8_t chunk[384];
    size_t n = strlen(encoded) / 2;
    if (upload.slot < 0 || !n || n > sizeof chunk || n > upload.record.length - upload.received ||
        !package_hex(encoded, chunk, n)) return "Invalid package chunk";
    if (!store->write(upload.offset + upload.received, chunk, n)) return "App storage write failed";
    upload.received += n;
    return NULL;
}

static const char *requirements(const App *app)
{
    uint32_t missing = device_missing(app->required);
    if (!missing) return NULL;
    static char reason[72];
    snprintf(reason, sizeof reason, "Required feature unavailable: %s", device_first_feature(missing));
    return reason;
}

static const char *finish(const char *current, char *restored)
{
    int slot = upload.slot;
    if (slot < 0 || upload.received != upload.record.length) return "Incomplete package";
    App app = {.record = upload.record};
    Package package;
    uint8_t *owned;
    if (!open_package(slot, &app, &package, &owned)) return "Package verification failed";
    if (apps[slot].record.format == RECORD_SQLITE && !apps[slot].record.database.bank) {
        free(owned);
        return "Private database unavailable";
    }
    if (apps[slot].revision && app.abi != apps[slot].abi) {
        free(owned);
        return "Cannot change app ABI on update";
    }
    if ((apps[slot].required & FEATURE_STORAGE_PROTECTED) && !(app.required & FEATURE_STORAGE_PROTECTED)) {
        free(owned);
        return "Cannot drop protected storage on update";
    }
    if (app.revision <= apps[slot].revision) {
        free(owned);
        return "Update requires a higher revision";
    }
    const char *missing = requirements(&app);
    if (missing) {
        free(owned);
        return missing;
    }
    EventFrame frame;
    app.record.format = app.abi;
    app.record.state = apps[slot].record.state;
    if (apps[slot].record.format >= RECORD_PRIVATE) {
        app.record.format = apps[slot].record.format;
        app.record.database = apps[slot].record.database;
        memcpy(app.record.data, apps[slot].record.data, sizeof app.record.data);
    }
    int previous = -1;
    // Two large Notes modules, their 64 KiB linear memories and the native
    // service stack cannot fit concurrently. At this point the new bank has
    // passed integrity checks. Its NVS selector is still the old one.
    int old_notes = -1;
    if (app.abi == ABI_NOTES && running >= 0 &&
        apps[running].record.length + app.record.length > 65536) {
        old_notes = running;
        activate(-1, NULL, NULL);
    }
    Vm *candidate = app.abi == ABI_EVENTS ? prepare_event(&package, &app.record, &frame, slot, &previous)
                                         : vm_prepare(&package, NOTES_READ, current, restored);
    if (!candidate) {
        free(owned);
        if (previous >= 0) launch_event(previous);
        if (old_notes >= 0 && !launch(old_notes, current, restored))
            return "Cannot restore Notes. Restart firmware";
        return app.abi == ABI_EVENTS ? "Incompatible event app" : "Incompatible Notes app";
    }
    if (!compatible_database(&app.record, candidate)) {
        vm_free(candidate);
        free(owned);
        if (previous >= 0) launch_event(previous);
        return "Incompatible SQLite schema";
    }
    if (app.abi == ABI_EVENTS && event_vm_data(candidate) && app.record.format != RECORD_SQLITE)
        app.record.format = RECORD_PRIVATE;
    if (!commit(slot, &app.record)) {
        vm_free(candidate);
        free(owned);
        return "Storage unconfirmed. Restart firmware";
    }
    apps[slot] = app;
    if (app.abi == ABI_EVENTS) {
        activate_event(slot, candidate, owned, frame);
        selected_event = true;
    } else activate(slot, candidate, owned);
    return NULL;
}

static const char *remove_app(int slot, const char *current, char *restored)
{
    if (slot < 0) return "App not installed";
    int next = running;
    Vm *fallback = NULL;
    uint8_t *owned = NULL;
    if (slot == running) {
        next = -1;
        for (int i = 0; i < APP_COUNT; i++) {
            if (i == slot || !apps[i].revision) continue;
            fallback = prepare(i, current, restored, &owned);
            if (fallback) { next = i; break; }
        }
        if (!fallback) restored[0] = 0;
    } else strcpy(restored, current ? current : "");
    const AppRecord removed = {.format = 1};
    if (!commit(slot, &removed)) {
        vm_free(fallback);
        free(owned);
        return "Storage unconfirmed. Restart firmware";
    }
    if (slot == running) {
        activate(next, fallback, owned);
    }
    if (slot == guest.slot) activate_event(-1, NULL, NULL, (EventFrame){0});
    apps[slot] = (App){0};
    return NULL;
}

// UART is the local owner's control surface. Each transfer is single-flight.
// List and status replies contain metadata only, never module or note bytes.
bool manager_command(char *args, const char *current, char *restored)
{
    const char *error = NULL;
    bool refresh = false;
    selected_event = false;
    if (running < 0) current = NULL;
    if (strncmp(args, "cart ", 5)) cart_abort();
    if (uncertain) error = "Storage unconfirmed. Restart firmware";
    else if (!strncmp(args, "cart ", 5)) {
        upload.slot = -1;
        bool mounted = cart_flags() != 0;
        if (mounted && !strcmp(args + 5, "eject")) close_portable();
        error = cart_command(args + 5, running >= 0 && !apps[running].record.bank, current, restored);
        // A failed physical unmount still drops the unlocked session.
        refresh = mounted != (cart_flags() != 0);
        // Release a large foreground guest before staging the three packages.
        // Its committed state remains in its slot if insertion later fails.
        if (!error && guest.vm && !strncmp(args + 5, "begin ", 6)) {
            strcpy(restored, current ? current : "");
            refresh = true;
        }
        if (refresh) {
            activate_event(-1, NULL, NULL, (EventFrame){0});
            memset(clipboard, 0, sizeof clipboard);
        }
    } else if (cart_flags() && (strncmp(args, "launch ", 7) || !cart_database(args + 7)))
        error = "Eject cartridge first";
    else if (!strncmp(args, "install ", 8)) error = begin(args + 8, false);
    else if (!strncmp(args, "update ", 7)) error = begin(args + 7, true);
    else if (!strncmp(args, "data ", 5)) error = append(args + 5);
    else {
        if (!strcmp(args, "commit")) {
            error = finish(current, restored);
            refresh = !error;
        } else if (!strncmp(args, "remove ", 7)) {
            error = remove_app(find(args + 7), current, restored);
            refresh = !error;
        } else if (!strncmp(args, "launch ", 7)) {
            int slot = find(args + 7);
            if (slot >= 0) error = requirements(&apps[slot]);
            if (cart_flags() && (slot < 0 || apps[slot].abi != ABI_EVENTS))
                error = !strcmp(args + 7, "contacts") ? "Install Contacts before insertion" : "Install Calculator before insertion";
            if (!error && slot >= 0 && apps[slot].abi == ABI_EVENTS) {
                selected_event = launch_event(slot);
                if (!selected_event) error = "Cannot launch app";
            } else if (!error && !launch(slot, current, restored)) error = "Cannot launch app";
            refresh = !error;
        } else if (!*args) error = "Invalid input";
        else if (strcmp(args, "cancel")) error = "Unknown manager command";
        upload.slot = -1;
    }
    if (selected_event) strcpy(restored, current ? current : "");
    if (error) {
        upload.slot = -1;
        printf("PM ERROR %s\n", error);
    } else puts("PM OK");
    return refresh;
}
