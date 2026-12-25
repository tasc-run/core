// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdbool.h>

// Disposable virtual FAT volume for local firmware tests. Single system owner.
#define RAM_CARD_ROOT "/simcard"
bool ram_card_mount(void);
bool ram_card_unmount(void);
