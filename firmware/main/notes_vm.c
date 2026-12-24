// SPDX-License-Identifier: MPL-2.0
#include "notes_vm.h"
#include "core.h"
#include "capabilities.h"
#include "wasm3.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

struct Vm {
    Package package;
    uint8_t grants;
    IM3Environment env;
    IM3Runtime runtime;
    IM3Module module;
    IM3Function load, save;
    uint32_t offset;
    unsigned reads, writes, checks;
    // Accessible only during the matching, synchronous guest call.
    const char *input;
    bool reading, called;
};

static Vm *active;
static const NotesStorage *storage;

enum { PAGE_BYTES = 65536, GAS = 2000000000 };

static uint8_t *buffer(Vm *vm)
{
    size_t size;
    uint8_t *memory = m3_GetMemory(vm->module, &size, 0);
    if (!memory || size != PAGE_BYTES || vm->offset > size - NOTE_BYTES) return NULL;
    return memory + vm->offset;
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

static bool link_app(Vm *vm)
{
    if (!(vm->grants & NOTES_READ)) return false;
    vm->env = m3_NewEnvironment();
    if (!vm->env) return false;
    vm->runtime = m3_NewRuntime(vm->env, 8192, vm);
    if (!vm->runtime) return false;
#define CHECK(expression) do { M3Result e = (expression); if (e) { \
    printf("WASM %s: %s\n", #expression, e); return false; } } while (0)
    CHECK(m3_SetResourceLimit(vm->runtime, c_m3Limit_MemoryBytes, PAGE_BYTES));
    CHECK(m3_SetResourceLimit(vm->runtime, c_m3Limit_GasUnits, GAS));
    CHECK(m3_ParseModule(vm->env, &vm->module, vm->package.module, vm->package.size));
    CHECK(m3_LoadModule(vm->runtime, vm->module));
    uint32_t memory;
    CHECK(m3_FindExportedMemory(vm->module, "memory", &memory));
    if (memory != 0) return false;
    CHECK(m3_LinkRawFunction(vm->module, "tasc", "note_read", "i(ii)", note_read));
    CHECK(m3_LinkRawFunction(vm->module, "tasc", "note_write", "i(ii)", note_write));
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
    if (device_missing(package->required)) return NULL;
    Vm *next = calloc(1, sizeof *next);
    if (!next) return NULL;
    next->package = *package;
    next->grants = package_grants(package, grants);
    if (!link_app(next) || !load(next, restored) || (current && strcmp(restored, current))) {
        vm_free(next);
        return NULL;
    }
    return next;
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
    return active && (active->grants & NOTES_WRITE);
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
