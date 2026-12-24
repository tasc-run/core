// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdbool.h>

// One active bundled Notes module, owned by the firmware UART task.
bool notes_start(bool (*read)(char *), bool (*write)(const char *));
bool notes_load(char *text);
bool notes_save(const char *text);
bool notes_app(const char *name, const char *current);
