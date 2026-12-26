// SPDX-License-Identifier: MPL-2.0
// Isolated UART bench. No radio, private keys or persistent state.
#include "core.h"
#include "console.h"
#include "esp_timer.h"
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

enum { CAPACITY = 32, LIFETIME = 900, ID_CHARS = 32 };
static struct {
    char id[ID_CHARS];
    int64_t until;
} seen[CAPACITY];
static unsigned slot;

static void reply(const char *text)
{
    uart_write_bytes(UART_NUM_0, text, strlen(text));
    uart_write_bytes(UART_NUM_0, "\n", 1);
}

static bool number(const char **cursor, uint32_t *value)
{
    const char *p = *cursor;
    if (*p < '0' || *p > '9' || (*p == '0' && p[1] != ' ')) return false;
    *value = 0;
    while (*p >= '0' && *p <= '9') {
        unsigned digit = *p++ - '0';
        if (*value > (UINT32_MAX - digit) / 10) return false;
        *value = *value * 10 + digit;
    }
    if (*p != ' ') return false;
    *cursor = p + 1;
    return true;
}

static bool envelope(const char *packet)
{
    size_t n = strlen(packet);
    if ((n != 120 && n != 250) || strspn(packet, "0123456789abcdef") != n) return false;
    if (n == 120) return !memcmp(packet + 32, "0101", 4);
    return !memcmp(packet + 32, "0102", 4) && !memcmp(packet + 60, "04", 2);
}

static void receive(const char *packet)
{
    uint32_t age, hops;
    if (!number(&packet, &age) || !number(&packet, &hops) || !envelope(packet)) {
        reply("drop format");
        return;
    }
    // Local enabling authorizes one wired test session. There is no
    // authentication of the operator or the claimed age on this serial link.
    enum { CONSENT = 1, RELAY = 16, DUPLICATE = 512, SESSION = 2048, FORWARD = 4 };
    unsigned flags = slot ? CONSENT | RELAY | SESSION : RELAY;
    int64_t now = esp_timer_get_time();
    unsigned free_slot = CAPACITY;
    for (unsigned i = 0; i < CAPACITY; ++i) {
        if (seen[i].until <= now) free_slot = i;
        else if (!memcmp(seen[i].id, packet, ID_CHARS)) flags |= DUPLICATE;
    }
    if (tasc_find_route(flags, age, hops) != FORWARD) {
        reply("drop policy");
        return;
    }
    // Never evict a live entry to admit a new ID.
    if (free_slot == CAPACITY) {
        reply("drop full");
        return;
    }
    memcpy(seen[free_slot].id, packet, ID_CHARS);
    // An untrusted sender cannot shorten retention by claiming age 899.
    seen[free_slot].until = now + LIFETIME * 1000000LL;
    char line[272];
    snprintf(line, sizeof line, "forward %u %u %s", (unsigned)age, (unsigned)hops + 1, packet);
    reply(line);
}

static void command(const char *line)
{
    if (!strcmp(line, "enable R1")) slot = 1;
    else if (!strcmp(line, "enable R2")) slot = 2;
    else if (!strcmp(line, "disable")) slot = 0;
    else if (!strncmp(line, "receive ", 8)) { receive(line + 8); return; }
    else if (strcmp(line, "status")) { reply("drop command"); return; }
    reply(slot == 1 ? "status R1" : slot == 2 ? "status R2" : "status off");
}

void app_main(void)
{
    console_init();
    reply("status off");
    char line[288];
    unsigned used = 0;
    bool invalid = false;
    for (;;) {
        uint8_t c;
        if (console_read(&c, portMAX_DELAY) != 1) continue;
        if (c == '\n') {
            if (used && line[used - 1] == '\r') --used;
            line[used] = 0;
            if (invalid) reply("drop format");
            else command(line);
            used = 0;
            invalid = false;
        } else if (used == sizeof line - 1 || (c != '\r' && (c < 32 || c > 126))) {
            invalid = true;
        } else line[used++] = (char)c;
    }
}
