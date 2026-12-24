// SPDX-License-Identifier: MPL-2.0
#include "app_manager.h"
#include "core.h"
#include "capabilities.h"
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
    uint8_t requested;
} App;

static App apps[APP_COUNT];
static const NotesStorage *storage;
static const AppStore *store;
static int running = -1;
static uint8_t *running_bytes;
static bool uncertain;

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
    return true;
invalid:
    free(*owned);
    *owned = NULL;
    return false;
}

static Vm *prepare(int slot, const char *current, char *restored, uint8_t **owned)
{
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
    upload.slot = -1;
    uncertain = false;
    memset(apps, 0, sizeof apps);
    for (int i = 0; i < APP_COUNT; ++i) {
        App app = {0};
        bool found = false;
        if (!store->get(i, &app.record, &found)) return false;
        if (found) {
            if (app.record.format != 1 || app.record.bank > 2) return false;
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

bool notes_set_access(bool writable)
{
    if (running < 0 || uncertain) return false;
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
        if (uncertain) return false;
        char restored[NOTE_BYTES + 1];
        const char *id = !strcmp(name, "rust") ? "notes-rust" : !strcmp(name, "go") ? "notes-go" : NULL;
        if (!id || !launch(find(id), current, restored)) return false;
    }
    if (running < 0) puts("NO APP");
    else vm_report(apps[running].record.id);
    for (int i = 0; i < APP_COUNT; ++i) {
        const App *app = &apps[i];
        if (app->revision) printf("INSTALLED %s %lu %s %s %08lx %08lx\n", app->record.id,
            (unsigned long)app->revision, app->requested & NOTES_WRITE ? "read,write" : "read",
            app->record.bank ? "local" : "bundled",
            (unsigned long)app->required, (unsigned long)app->optional);
        else if (app->record.id[0]) printf("INSTALLED %s 0 invalid local 00000000 00000000\n", app->record.id);
    }
    return true;
}

static bool hex(const char *input, uint8_t *out, size_t count)
{
    static const char digits[] = "0123456789abcdef";
    if (!input || strlen(input) != count * 2) return false;
    for (size_t i = 0; i < count; ++i) {
        const char *a = strchr(digits, input[2 * i]);
        const char *b = strchr(digits, input[2 * i + 1]);
        if (!a || !b) return false;
        out[i] = (uint8_t)((a - digits) * 16 + (b - digits));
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
        !hex(digest, record.pin, sizeof record.pin) || strtok(NULL, " ")) return "Invalid transfer";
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
        !hex(encoded, chunk, n)) return "Invalid package chunk";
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
    if (app.revision <= apps[slot].revision) {
        free(owned);
        return "Update requires a higher revision";
    }
    const char *missing = requirements(&app);
    if (missing) {
        free(owned);
        return missing;
    }
    Vm *candidate = vm_prepare(&package, NOTES_READ, current, restored);
    if (!candidate) {
        free(owned);
        return "Incompatible Notes app";
    }
    if (!commit(slot, &app.record)) {
        vm_free(candidate);
        free(owned);
        return "Storage unconfirmed. Restart firmware";
    }
    apps[slot] = app;
    activate(slot, candidate, owned);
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
    } else if (current) strcpy(restored, current);
    const AppRecord removed = {.format = 1};
    if (!commit(slot, &removed)) {
        vm_free(fallback);
        free(owned);
        return "Storage unconfirmed. Restart firmware";
    }
    if (slot == running) {
        activate(next, fallback, owned);
    }
    apps[slot] = (App){0};
    return NULL;
}

// UART is the local owner's control surface. Each transfer is single-flight.
// List and status replies contain metadata only, never module or note bytes.
bool manager_command(char *args, const char *current, char *restored)
{
    const char *error = NULL;
    bool refresh = false;
    if (running < 0) current = NULL;
    if (uncertain) error = "Storage unconfirmed. Restart firmware";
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
            if (!error && !launch(slot, current, restored)) error = "Cannot launch app";
            refresh = !error;
        } else if (!*args) error = "Invalid input";
        else if (strcmp(args, "cancel")) error = "Unknown manager command";
        upload.slot = -1;
    }
    if (error) {
        upload.slot = -1;
        printf("PM ERROR %s\n", error);
    } else puts("PM OK");
    return refresh;
}
