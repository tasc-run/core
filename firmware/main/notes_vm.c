// SPDX-License-Identifier: MPL-2.0
#include "notes_vm.h"
#include "cartridge.h"
#include "event_vm.h"
#include "core.h"
#include "capabilities.h"
#include "peripherals.h"
#include "wasm3.h"
#include "m3_env.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    ReadPage read;
    unsigned slot, page;
    uint8_t clean[DB_VIEW];
} Cursor;

struct Vm {
    Cursor *cursor;
    Package package;
    uint8_t grants;
    IM3Environment env;
    IM3Runtime runtime;
    IM3Module module;
    IM3Function load, save, event, view, layout, service;
    uint8_t *mail;
    uint32_t kind;
    uint8_t *data, *clipboard;
    // Freeze the schema before the first event. A guest may change its own memory.
    DbSchema *schema;
    uint32_t offset;
    unsigned reads, writes, checks;
    // Accessible only during the matching, synchronous guest call.
    const char *input;
    bool reading, called;
    uint8_t queries_left, changes_left;
    DeviceEvent *io;
};

static Vm *active;
static const NotesStorage *storage;

enum { PAGE_BYTES = 65536, GAS = 2000000000, EVENT_GAS = 1000000, SERVICE_GAS = 20000000 };

#ifdef ESP_PLATFORM
#include "esp_heap_caps.h"
// Wasm3 allocates a linear page plus its header via m3_Realloc_Impl. Keep
// space for the current editor while validating a candidate beside Notes.
// Preserve wasm3's zero-fill contract. ESP-IDF free() accepts both heaps.
void *__real_m3_Realloc_Impl(void *ptr, size_t size, size_t previous);
void *__wrap_m3_Realloc_Impl(void *ptr, size_t size, size_t previous)
{
    if (size < PAGE_BYTES) return __real_m3_Realloc_Impl(ptr, size, previous);
    if (size == previous) return ptr;
    uint8_t *next = heap_caps_realloc(ptr, size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (next && size > previous) memset(next + previous, 0, size - previous);
    return next;
}
#endif

static uint8_t *buffer(Vm *vm)
{
    size_t size;
    uint8_t *memory = m3_GetMemory(vm->module, &size, 0);
    if (!memory || size != PAGE_BYTES || vm->offset > size - NOTE_BYTES) return NULL;
    return memory + vm->offset;
}

// The host sees only this guest's restored, possibly still unsaved rows.
static m3ApiRawFunction(query_rows)
{
    m3ApiReturnType(int32_t)
    m3ApiGetArg(int32_t, table)
    m3ApiGetArg(int32_t, column)
    m3ApiGetArg(int32_t, op)
    m3ApiGetArg(int64_t, value)
    m3ApiGetArg(int32_t, offset)
    Vm *vm = m3_GetUserData(runtime);
    if (!vm->schema || !vm->data || !vm->queries_left) m3ApiReturn(-1)
    vm->queries_left--;
    m3ApiReturn(db_query(vm->schema, vm->data, table, column, op, value, offset))
}

static m3ApiRawFunction(select_page)
{
    m3ApiReturnType(int32_t)
    m3ApiGetArg(int32_t, page)
    Vm *vm = m3_GetUserData(runtime);
    Cursor *c = vm->cursor;
    if (!c) m3ApiReturn(-1)
    if (page == -1 || page == (int32_t)c->page) m3ApiReturn((int32_t)c->page)
    if (page < 0 || (unsigned)page >= db_pages(vm->schema) || !vm->changes_left ||
        memcmp(vm->data, c->clean, DB_VIEW)) m3ApiReturn(-1)
    // Keep both the previous page and its baseline intact on read failure.
    vm->changes_left--;
    uint8_t next[DB_VIEW];
    if (!c->read(c->slot, (unsigned)page, next)) m3ApiReturn(-1)
    memcpy(c->clean, next, DB_VIEW);
    memcpy(vm->data, next, DB_VIEW);
    c->page = (unsigned)page;
    m3ApiReturn(page)
}

static m3ApiRawFunction(device_io)
{
    m3ApiReturnType(int32_t)
    m3ApiGetArg(int32_t, service)
    m3ApiGetArg(int32_t, field)
    m3ApiGetArg(int32_t, value)
    Vm *vm = m3_GetUserData(runtime);
    uint32_t declared = vm->package.required | vm->package.optional;
    m3ApiReturn(vm->io ? peripherals_call(vm->io, declared, service, field, value) : 0)
}

static m3ApiRawFunction(feature)
{
    m3ApiReturnType(int32_t)
    m3ApiGetArg(uint32_t, bit)
    const Vm *vm = m3_GetUserData(runtime);
    uint32_t declared = vm->package.required | vm->package.optional;
    // One bit per call. This is discovery only, never a permission grant.
    m3ApiReturn(bit && !(bit & (bit - 1)) && (bit & declared & device_enabled()))
}

// Copies are limited to the exact buffer advertised by this module. Neither
// import exposes storage handles or a way to persist bytes during a guest call.
static m3ApiRawFunction(note_read)
{
    m3ApiReturnType(int32_t)
    m3ApiGetArg(uint32_t, ptr)
    m3ApiGetArg(uint32_t, cap)
    Vm *vm = m3_GetUserData(runtime);
    if (!vm->input || !vm->reading || vm->called || !(vm->grants & NOTES_READ))
        m3ApiTrap("Unexpected Notes read");
    if (ptr != vm->offset || cap != NOTE_BYTES)
        m3ApiTrap(m3Err_trapOutOfBoundsMemoryAccess);
    uint8_t *dest = buffer(vm);
    if (!dest) m3ApiTrap(m3Err_trapOutOfBoundsMemoryAccess);
    size_t n = strlen(vm->input);
    memcpy(dest, vm->input, n);
    vm->called = true;
    m3ApiReturn((int32_t)n)
}

static m3ApiRawFunction(note_write)
{
    m3ApiReturnType(int32_t)
    m3ApiGetArg(uint32_t, ptr)
    m3ApiGetArg(uint32_t, len)
    Vm *vm = m3_GetUserData(runtime);
    if (!vm->input || vm->reading || vm->called || !(vm->grants & NOTES_WRITE))
        m3ApiTrap("Unexpected Notes write");
    if (ptr != vm->offset || len > NOTE_BYTES || len != strlen(vm->input))
        m3ApiTrap(m3Err_trapOutOfBoundsMemoryAccess);
    uint8_t *src = buffer(vm);
    if (!src || memcmp(src, vm->input, len)) m3ApiTrap(m3Err_trapOutOfBoundsMemoryAccess);
    vm->called = true;
    m3ApiReturn((int32_t)len)
}

static bool invoke(Vm *vm, IM3Function fn, const uint32_t *arg, int32_t expected)
{
    int32_t result;
    const void *args[] = {arg};
    const void *results[] = {&result};
    M3Result error = m3_SetResourceLimit(vm->runtime, c_m3Limit_GasUnits, GAS);
    if (!error) error = m3_Call(fn, arg ? 1 : 0, args);
    if (!error) error = m3_GetResults(fn, 1, results);
    if (error) printf("WASM trap: %s\n", error);
    return !error && result == expected && m3_GetResourceUsage(vm->runtime, c_m3Limit_GasUnits) > 0;
}

static bool transfer(Vm *vm, char *out, const char *text)
{
    if (!vm || !(vm->grants & (out ? NOTES_READ : NOTES_WRITE))) return false;
    size_t n = strlen(text);
    uint8_t *bytes = buffer(vm);
    if (!bytes || n > NOTE_BYTES) return false;
    vm->input = text;
    vm->reading = out != NULL;
    vm->called = false;
    uint32_t length = n;
    if (!out) memcpy(bytes, text, n);
    bool ok = out ? invoke(vm, vm->load, NULL, length) : invoke(vm, vm->save, &length, length);
    vm->input = NULL;
    if (!ok || !vm->called || memcmp(bytes, text, n)) return false;
    if (out) {
        memcpy(out, bytes, n);
        out[n] = '\0';
        vm->reads++;
    } else {
        vm->writes++;
    }
    return true;
}

// The pinned interpreter does not expose a public import iterator. Unlinked
// functions can remain dormant until called, so check the parsed import table
// even if no guest call has tried to access a forbidden service.
static bool event_imports(IM3Module module, bool *queries, bool *pages, bool *io)
{
    if (module->numMemories != 1 || module->memories[0]->imported || module->numFuncImports > 4)
        return false;
    for (unsigned i = 0; i < module->numGlobals; ++i)
        if (module->globals[i].imported) return false;
    for (unsigned i = 0; i < module->numTables; ++i)
        if (module->tables[i]->imported) return false;
#if d_m3HasExceptionHandling || d_m3HasStackSwitching
    for (unsigned i = 0; i < module->numTags; ++i)
        if (module->tags[i].imported) return false;
#endif
    bool features = false;
    for (unsigned i = 0; i < module->numFuncImports; ++i) {
        const M3ImportInfo *import = &module->functions[i].import;
        if (strcmp(import->moduleUtf8, "tasc")) return false;
        if (!features && !strcmp(import->fieldUtf8, "feature")) features = true;
        else if (!*io && !strcmp(import->fieldUtf8, "device")) *io = true;
        else if (!*queries && !strcmp(import->fieldUtf8, "query")) *queries = true;
        else if (!*pages && !strcmp(import->fieldUtf8, "page")) *pages = true;
        else return false;
    }
    return true;
}

// Widget buffers live in the guest's single fixed page. Resolve each export
// once, before restoring any private bytes. No guest receives an NVS handle.
static bool widget_buffer(Vm *vm, const char *name, size_t length, uint8_t **out)
{
    IM3Function fn;
    M3Result status = m3_FindFunctionIn(&fn, vm->module, name);
    if (status) return status == m3Err_functionLookupFailed;
    uint32_t offset;
    const void *result[] = {&offset};
    if (!vm->layout || m3_GetArgCount(fn) || m3_GetRetCount(fn) != 1 ||
        m3_GetRetType(fn, 0) != c_m3Type_i32 || m3_Call(fn, 0, NULL) ||
        m3_GetResults(fn, 1, result)) return false;
    size_t size;
    uint8_t *base = m3_GetMemory(vm->module, &size, 0);
    if (!base || size != PAGE_BYTES || offset > size - length) return false;
    *out = base + offset;
    return true;
}

static bool link_app(Vm *vm, bool *pressure)
{
    const bool events = vm->package.abi == ABI_EVENTS;
    bool queries = false, pages = false, io = false;
    if (!events && !(vm->grants & NOTES_READ)) return false;
    vm->env = m3_NewEnvironment();
    if (!vm->env) { *pressure = true; return false; }
    vm->runtime = m3_NewRuntime(vm->env, 8192, vm);
    if (!vm->runtime) { *pressure = true; return false; }
#define CHECK(expression) do { M3Result e = (expression); if (e) { \
    if (e == m3Err_mallocFailed || e == m3Err_mallocFailedCodePage) *pressure = true; \
    else printf("WASM %s: %s\n", #expression, e); \
    return false; } } while (0)
    CHECK(m3_SetResourceLimit(vm->runtime, c_m3Limit_MemoryBytes, PAGE_BYTES));
    CHECK(m3_SetResourceLimit(vm->runtime, c_m3Limit_GasUnits, events ? EVENT_GAS : GAS));
    if (events) CHECK(m3_SetResourceLimit(vm->runtime, c_m3Limit_TableElements, 256));
    CHECK(m3_ParseModule(vm->env, &vm->module, vm->package.module, vm->package.size));
    CHECK(m3_LoadModule(vm->runtime, vm->module));
    uint32_t memory;
    CHECK(m3_FindExportedMemory(vm->module, "memory", &memory));
    if (memory != 0) return false;
    if (events) {
        if (!event_imports(vm->module, &queries, &pages, &io)) return false;
        if (io) {
            if (vm->package.format != 1) return false;
            CHECK(m3_LinkRawFunction(vm->module, "tasc", "device", "i(iii)", device_io));
        }
        if (pages) {
            if (vm->package.format != 1) return false;
            CHECK(m3_LinkRawFunction(vm->module, "tasc", "page", "i(i)", select_page));
        }
        if (queries) {
            if (vm->package.format != 1) return false;
            CHECK(m3_LinkRawFunction(vm->module, "tasc", "query", "i(iiiIi)", query_rows));
        }
    } else {
        CHECK(m3_LinkRawFunction(vm->module, "tasc", "note_read", "i(ii)", note_read));
        CHECK(m3_LinkRawFunction(vm->module, "tasc", "note_write", "i(ii)", note_write));
    }
    if (vm->package.format == 1) {
        M3Result result = m3_LinkRawFunction(vm->module, "tasc", "feature", "i(i)", feature);
        if (result && result != m3Err_functionLookupFailed) return false;
    }
    CHECK(m3_CompileModule(vm->module));
    IM3Function init;
    M3Result lookup = m3_FindFunctionIn(&init, vm->module, "_initialize");
    if (lookup && lookup != m3Err_functionLookupFailed) return false;
    if (!lookup) {
        if (m3_GetArgCount(init) || m3_GetRetCount(init)) return false;
        CHECK(m3_Call(init, 0, NULL));
    }
    if (events) {
        CHECK(m3_FindFunctionIn(&vm->event, vm->module, "tasc_event"));
        CHECK(m3_FindFunctionIn(&vm->view, vm->module, "tasc_view"));
        IM3Function layout = NULL;
        M3Result status = m3_FindFunctionIn(&layout, vm->module, "tasc_ui");
        if (status && status != m3Err_functionLookupFailed) return false;
        if (!status) {
            if (m3_GetArgCount(layout) || m3_GetRetCount(layout) != 1 ||
                m3_GetRetType(layout, 0) != c_m3Type_i32) return false;
            vm->layout = layout;
        }
        IM3Function functions[] = {vm->event, vm->view};
        for (unsigned i = 0; i < 2; ++i) {
            IM3Function fn = functions[i];
            if (m3_GetRetCount(fn) != 1 || m3_GetRetType(fn, 0) != c_m3Type_i32 ||
                m3_GetArgCount(fn) != 3 - i) return false;
            for (unsigned j = 0; j < 3 - i; ++j)
                if (m3_GetArgType(fn, j) != c_m3Type_i32) return false;
        }
        if (!widget_buffer(vm, "tasc_data", EVENT_DATA_BYTES, &vm->data) ||
            !widget_buffer(vm, "tasc_clipboard", EVENT_CLIP_BYTES, &vm->clipboard)) return false;
        if (!widget_buffer(vm, "tasc_services", ORG_MAIL, &vm->mail)) return false;
        if (vm->mail) {
            IM3Function kind;
            if (vm->data || vm->clipboard || queries || pages || io ||
                !(vm->package.requested & DATA_WRITE) ||
                m3_FindFunctionIn(&kind, vm->module, "tasc_service_kind") ||
                m3_FindFunctionIn(&vm->service, vm->module, "tasc_step_service")) return false;
            IM3Function pair[] = {kind, vm->service};
            for (unsigned i = 0; i < 2; ++i)
                if (m3_GetArgCount(pair[i]) != i || m3_GetRetCount(pair[i]) != 1 ||
                    m3_GetRetType(pair[i], 0) != c_m3Type_i32) return false;
            const void *value[] = {&vm->kind};
            if (m3_GetArgType(vm->service, 0) != c_m3Type_i32 || m3_Call(kind, 0, NULL) ||
                m3_GetResults(kind, 1, value) || vm->kind < 1 || vm->kind > 3) return false;
        }
        uint8_t *descriptor = NULL;
        if (!widget_buffer(vm, "tasc_sqlite", sizeof(DbSchema), &descriptor)) return false;
        if (queries && (!descriptor || (memcmp(descriptor, "SQL2", 4) && memcmp(descriptor, "SQL3", 4)))) return false;
        if (pages && (!descriptor || memcmp(descriptor, "SQL3", 4))) return false;
        if (descriptor) {
            if (!vm->data) return false;
            vm->schema = malloc(sizeof *vm->schema);
            if (!vm->schema) { *pressure = true; return false; }
            memcpy(vm->schema, descriptor, sizeof *vm->schema);
            if (!db_valid(vm->schema)) return false;
        }
        return !vm->data || !vm->clipboard || vm->data + EVENT_DATA_BYTES <= vm->clipboard ||
               vm->clipboard + EVENT_CLIP_BYTES <= vm->data;
    }
    IM3Function location;
    CHECK(m3_FindFunction(&location, vm->runtime, "buffer"));
    CHECK(m3_FindFunction(&vm->load, vm->runtime, "load"));
    CHECK(m3_FindFunction(&vm->save, vm->runtime, "save"));
    if (m3_GetArgCount(location) || m3_GetArgCount(vm->load) ||
        m3_GetArgCount(vm->save) != 1 || m3_GetArgType(vm->save, 0) != c_m3Type_i32)
        return false;
    IM3Function functions[] = {location, vm->load, vm->save};
    for (unsigned i = 0; i < 3; i++) {
        if (m3_GetRetCount(functions[i]) != 1 || m3_GetRetType(functions[i], 0) != c_m3Type_i32)
            return false;
    }
    CHECK(m3_Call(location, 0, NULL));
    const void *results[] = {&vm->offset};
    CHECK(m3_GetResults(location, 1, results));
#undef CHECK
    uint8_t *bytes = buffer(vm);
    if (!bytes) return false;
    // Exercise the guest validator directly, bypassing native UART validation.
    // Imports are closed here. Rejection must be -1, never a trap or a write.
    const uint32_t lengths[] = {1, 1, NOTE_BYTES + 1};
    const uint8_t invalid[] = {0xff, 0x1f, 'a'};
    for (unsigned i = 0; i < 3; i++) {
        bytes[0] = invalid[i];
        if (!invoke(vm, vm->save, &lengths[i], -1)) return false;
        vm->checks++;
    }
    return true;
}

void vm_free(Vm *vm)
{
    if (!vm) return;
    if (vm->runtime) m3_FreeRuntime(vm->runtime);
    if (vm->env) m3_FreeEnvironment(vm->env);
    free(vm->cursor);
    free(vm->schema);
    free(vm);
}

static bool load(Vm *vm, char *text)
{
    char stored[NOTE_BYTES + 1];
    return vm && (vm->grants & NOTES_READ) && storage->read(stored) && transfer(vm, text, stored);
}

void vm_storage(const NotesStorage *drivers)
{
    storage = drivers;
}

Vm *vm_prepare(const Package *package, uint8_t grants, const char *current, char *restored)
{
    if (package->abi != ABI_NOTES || device_missing(package->required)) return NULL;
    Vm *next = calloc(1, sizeof *next);
    if (!next) return NULL;
    next->package = *package;
    next->grants = package_grants(package, grants);
    bool pressure = false;
    if (!link_app(next, &pressure) || !load(next, restored) || (current && strcmp(restored, current))) {
        vm_free(next);
        return NULL;
    }
    return next;
}

static bool valid_label(const char *text, unsigned length)
{
    if (!text[0]) return false;
    bool ended = false;
    for (unsigned i = 0; i < length; ++i) {
        if (!text[i]) ended = true;
        else if (ended || text[i] < 32 || text[i] > 126) return false;
    }
    return ended;
}

static bool load_layout(Vm *vm, WidgetLayout *layout)
{
    uint32_t offset;
    const void *result[] = {&offset};
    if (m3_Call(vm->layout, 0, NULL) || m3_GetResults(vm->layout, 1, result)) return false;
    size_t size;
    const uint8_t *base = m3_GetMemory(vm->module, &size, 0);
    if (!base || size != PAGE_BYTES || offset > size - sizeof *layout) return false;
    memcpy(layout, base + offset, sizeof *layout);
    unsigned width = layout->columns, count = layout->count;
    if (memcmp(layout->magic, "TUI1", 4) || layout->reserved[0] || layout->reserved[1] ||
        !width || width > 4 || !count || count > 5 * width || count % width ||
        !valid_label(layout->title, sizeof layout->title)) return false;
    for (unsigned i = 0; i < count; ++i) {
        const WidgetKey *key = &layout->keys[i];
        if (key->action < 33 || key->action > 126 || key->primary > 1 ||
            !valid_label(key->label, sizeof key->label)) return false;
        for (unsigned j = 0; j < i; ++j)
            if (key->action == layout->keys[j].action) return false;
    }
    return true;
}

static bool read_field(Vm *vm, uint32_t state, uint32_t field, char *out, size_t capacity)
{
    uint32_t offset;
    const void *query[] = {&state, &field};
    const void *result[] = {&offset};
    if (m3_Call(vm->view, 2, query) || m3_GetResults(vm->view, 1, result)) return false;
    size_t size;
    const uint8_t *base = m3_GetMemory(vm->module, &size, 0);
    if (!base || size != PAGE_BYTES || offset >= size) return false;
    for (size_t i = 0; i < capacity && i < size - offset; ++i) {
        uint8_t c = base[offset + i];
        out[i] = (char)c;
        if (!c) return true;
        if (c < 32 || c > 126) return false;
    }
    return false;
}

static bool step_guest(Vm *vm, uint32_t event, uint32_t value, uint32_t state, EventFrame *out)
{
    if (!vm || !vm->event || event > EVENT_PASTE || (event >= EVENT_KEY && !vm->layout) ||
        (event >= EVENT_OLDER && event <= EVENT_ERASE_HISTORY && !vm->data) ||
        (event >= EVENT_COPY && !vm->clipboard) || device_missing(vm->package.required)) return false;
    const uint32_t declared = vm->package.required | vm->package.optional;
    if (event == EVENT_TICK && !(declared & device_enabled() & FEATURE_TIMER)) return false;
    // Wasm gas excludes work in host calls. Bound database work per event.
    vm->queries_left = 8;
    vm->changes_left = 4;
    // One execution budget covers the event and all three view queries.
    uint32_t next, fields[3];
    const void *args[] = {&event, &value, &state};
    const void *result[] = {&next};
    if (m3_SetResourceLimit(vm->runtime, c_m3Limit_GasUnits, EVENT_GAS) ||
        m3_Call(vm->event, 3, args) || m3_GetResults(vm->event, 1, result)) return false;
    vm->io->send = false;
    if (vm->layout) {
        *out = (EventFrame){.state = next};
        WidgetPage *page = &out->page;
        return load_layout(vm, &page->layout) &&
               read_field(vm, next, 3, page->value, sizeof page->value) &&
               read_field(vm, next, 4, page->caption, sizeof page->caption);
    }
    for (uint32_t i = 0; i < 3; ++i) {
        const void *query[] = {&next, &i};
        const void *field[] = {&fields[i]};
        if (m3_Call(vm->view, 2, query) || m3_GetResults(vm->view, 1, field)) return false;
    }
    if (!fields[1] || fields[1] > 3600 || fields[0] > fields[1] || fields[2] > 1 ||
        (fields[2] && (!fields[0] || event == EVENT_RESTORE || event == EVENT_SUSPEND ||
                       !(declared & device_enabled() & FEATURE_TIMER)))) return false;
    *out = (EventFrame){.state = next, .remaining = fields[0], .duration = fields[1], .running = fields[2] != 0};
    return true;
}

unsigned service_kind(const Vm *vm) { return vm ? vm->kind : 0; }

int service_step(Vm *vm, unsigned action, uint8_t *mail)
{
    if (!vm || !vm->kind || device_missing(vm->package.required)) return -1;
    uint32_t op = 0;
    const void *args[] = {&action}, *results[] = {&op};
    memcpy(vm->mail, mail, ORG_MAIL);
    M3Result status = m3_SetResourceLimit(vm->runtime, c_m3Limit_GasUnits, SERVICE_GAS);
    if (!status) status = m3_Call(vm->service, 1, args);
    if (!status) status = m3_GetResults(vm->service, 1, results);
    if (status) {
        memset(vm->mail, 0, ORG_MAIL);
        printf("Service VM: %s\n", status);
        return -1;
    }
    // Ignore any attempt to modify system inputs, including the grant mask.
    memcpy(mail + 3200, vm->mail + 3200, ORG_MAIL - 3200);
    memset(vm->mail, 0, ORG_MAIL);
    return (int)op;
}

const DbSchema *event_vm_schema(const Vm *vm) { return vm->schema; }
const uint8_t *event_vm_data(const Vm *vm) { return vm->data; }
bool event_vm_step(Vm *vm, uint32_t event, uint32_t value, uint32_t state, EventFrame *out)
{
    if (!vm) return false;
    DeviceEvent io = {.send = event == EVENT_KEY && value == 'S'};
    vm->io = &io;
    bool ok = step_guest(vm, event, value, state, out);
    vm->io = NULL;
    peripherals_commit(&io, ok);
    return ok;
}

uint8_t *event_vm_clipboard(Vm *vm) { return vm->clipboard; }

unsigned event_vm_page(const Vm *vm) { return vm->cursor ? vm->cursor->page : 0; }

bool event_vm_dirty(const Vm *vm, const uint8_t *first)
{
    return vm->data && memcmp(vm->data, vm->cursor ? vm->cursor->clean : first, DB_VIEW);
}

void event_vm_saved(Vm *vm)
{
    if (vm->cursor) memcpy(vm->cursor->clean, vm->data, DB_VIEW);
}

void event_vm_restore_rows(Vm *vm, const uint8_t *rows)
{
    if (vm->data) memcpy(vm->data, vm->cursor ? vm->cursor->clean : rows, DB_VIEW);
}

Vm *event_vm_new(const Package *package, uint32_t saved, const uint8_t *data, EventFrame *out,
                 unsigned slot, ReadPage read_page, bool *pressure)
{
    *pressure = false;
    if (package->abi != ABI_EVENTS || device_missing(package->required)) return NULL;
    Vm *vm = calloc(1, sizeof *vm);
    if (!vm) { *pressure = true; return NULL; }
    vm->package = *package;
    if (!link_app(vm, pressure) || (vm->data && !data)) goto invalid;
    if (vm->data) memcpy(vm->data, data, EVENT_DATA_BYTES);
    if (db_pages(vm->schema) > 1) {
        if (!read_page) goto invalid;
        vm->cursor = calloc(1, sizeof(Cursor));
        if (!vm->cursor) { *pressure = true; goto invalid; }
        vm->cursor->slot = slot;
        vm->cursor->read = read_page;
        event_vm_saved(vm);
    }
    if (vm->clipboard) memset(vm->clipboard, 0, EVENT_CLIP_BYTES);
    if (event_vm_step(vm, EVENT_RESTORE, 0, saved, out)) return vm;
invalid:
    vm_free(vm);
    return NULL;
}

void vm_select(Vm *next)
{
    vm_free(active);
    active = next;
}

bool notes_load(char *text)
{
    if (!active) {
        text[0] = 0;
        return true;
    }
    return load(active, text);
}

bool notes_save(const char *text)
{
    return notes_can_write() && transfer(active, NULL, text) && storage->write(text);
}

bool notes_can_write(void)
{
    return active && (active->grants & NOTES_WRITE) &&
           (cart_flags() & (CART_NOTE | CART_READ_ONLY)) != (CART_NOTE | CART_READ_ONLY);
}

void vm_grant(uint8_t policy)
{
    active->grants = package_grants(&active->package, policy);
}

void vm_report(const char *id)
{
    const char *name = !strcmp(id, "notes-rust") ? "rust" : !strcmp(id, "notes-go") ? "go" : id;
    printf("WASM %s bytes=%u reads=%u writes=%u checks=%u\n", name,
           (unsigned)active->package.size, active->reads, active->writes, active->checks);
    printf("PACKAGE %s revision=%lu requested=%s access=%s\n", id,
           (unsigned long)active->package.revision,
           active->package.requested & NOTES_WRITE ? "read,write" : "read",
           notes_can_write() ? "write" : "read");
}
