// SPDX-License-Identifier: MPL-2.0
// Host-side interpreter budget check. Run in the pinned firmware image.
#include "wasm3.h"
#include "m3_env.h"
#include <assert.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

#define CHECK(call) do { M3Result error = (call); if (error) { \
    fprintf(stderr, "%s failed: %s\n", #call, error); return 1; } } while (0)

int main(int argc, char **argv)
{
    assert(argc == 2);
    FILE *file = fopen(argv[1], "rb");
    assert(file);
    uint8_t bytes[65536];
    size_t n = fread(bytes, 1, sizeof bytes, file);
    fclose(file);
    assert(n > 88 && n < sizeof bytes);
    IM3Environment env = m3_NewEnvironment();
    IM3Runtime rt = m3_NewRuntime(env, 8192, NULL);
    IM3Module mod;
    IM3Function step, kind, mem;
    CHECK(m3_SetResourceLimit(rt, c_m3Limit_MemoryBytes, 65536));
    CHECK(m3_SetResourceLimit(rt, c_m3Limit_GasUnits, 1000000));
    CHECK(m3_SetResourceLimit(rt, c_m3Limit_TableElements, 256));
    CHECK(m3_ParseModule(env, &mod, bytes + 56, n - 88));
    CHECK(m3_LoadModule(rt, mod));
    CHECK(m3_CompileModule(mod));
    CHECK(m3_FindFunctionIn(&step, mod, "tasc_step_service"));
    CHECK(m3_FindFunctionIn(&kind, mod, "tasc_service_kind"));
    CHECK(m3_FindFunctionIn(&mem, mod, "tasc_services"));
    unsigned k, base;
    const void *kv[] = {&k}, *bv[] = {&base};
    CHECK(m3_Call(kind, 0, NULL));
    CHECK(m3_GetResults(kind, 1, kv));
    CHECK(m3_Call(mem, 0, NULL));
    CHECK(m3_GetResults(mem, 1, bv));
    size_t size;
    uint8_t *w = m3_GetMemory(mod, &size, 0) + base;
    assert(size == 65536 && base <= size - 4096);
    unsigned peak = 0;
    for (unsigned scenario = 0; scenario < 4; ++scenario) {
        memset(w, 0, 4096);
        // Late December exercises month conversion, an extended title on every
        // displayed day and a full descending input order.
        bool fresh = scenario == 3;
        unsigned utc = fresh ? 30590640 : scenario == 0 ? 30500000 : 68366214;
        if (!fresh) memset(w + 12, 1, 4);
        memcpy(w, &utc, 4);
        memcpy(w + 4, &utc, 4);
        w[16] = 7;
        for (unsigned i = 0; !fresh && i < 32; ++i) {
            uint8_t *p = w + 128 + i * 96;
            unsigned d = utc - (scenario == 0 ? i : i * 1440 - 4 * 1440);
            memcpy(p, &d, 4);
            p[4] = k;
            memset(p + 8, 65, 79);
            if (scenario == 2) {
                for (unsigned j = 0; j < 78; j += 2) memcpy(p + 8 + j, "è", 2);
            }
        }
        // Repeat the first-save regression on an empty category with a non-ASCII title.
        const unsigned write[] = {1, 2, 8, 3, 3, 3, 3, 3, 0};
        const unsigned full[] = {1, 4, 4, 7, 2, 8, 3, 3, 3, 3, 3, 1, 3, 2, 8, 7};
        const unsigned *actions = fresh ? write : full;
        unsigned length = (fresh ? sizeof write : sizeof full) / sizeof(*actions);
        for (unsigned i = 0; i < length; ++i) {
            memset(w + 20, 0, 80);
            if (actions[i] == 8) {
                if (fresh) strcpy((char *)w + 20, "Caffè e tè");
                else memset(w + 20, 66, 79);
            }
            unsigned ret;
            const void *args[] = {actions + i}, *output[] = {&ret};
            CHECK(m3_SetResourceLimit(rt, c_m3Limit_GasUnits, 20000000));
            CHECK(m3_Call(step, 1, args));
            CHECK(m3_GetResults(step, 1, output));
            unsigned gas = m3_GetResourceUsage(rt, c_m3Limit_GasUnits);
            if (gas > peak) peak = gas;
            if (fresh && i == 7) {
                assert(ret == 1 && w[3204] == k && !w[3296]);
                w[17] = 1;
                w[18] = k == 1 ? 1 : k == 3 ? 2 : 3;
                memcpy(w + 128 + (w[18] - 1) * 96, w + 3200, 96);
            } else if (fresh) {
                assert(ret == 0);
                if (i == 8) assert(strstr((const char *)w + 3328 + 2 * 64, "Caffè e tè"));
            } else if (i == 10) assert(ret == 1);
        }
    }
    printf("%s peak %u\n", argv[1], peak);
    m3_FreeRuntime(rt);
    m3_FreeEnvironment(env);
    return 0;
}
