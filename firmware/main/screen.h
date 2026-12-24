// SPDX-License-Identifier: MPL-2.0
#pragma once

#include "shell.h"

void screen_draw(const Shell *shell);
void screen_dump(void (*line)(const char *text));
