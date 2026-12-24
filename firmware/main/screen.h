// SPDX-License-Identifier: MPL-2.0
#pragma once

#include "shell.h"

void screen_draw(const Shell *shell);
void screen_dump(void (*line)(const char *text));
void screen_edit(const Shell *shell, const char *text, unsigned start, unsigned end);
