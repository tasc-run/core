// SPDX-License-Identifier: MPL-2.0
#pragma once
#include "app_manager.h"

enum { CART_APPS = 1, CART_NOTE = 2, CART_ORGANIZER = 4, CART_READ_ONLY = 8, CART_DATABASE = 16, CART_CONTACTS = 32, CART_PROTECTED = 64 };

// The mounted image is volatile. The virtual media driver owns its durable copy.
unsigned cart_flags(void);
void cart_abort(void);
const char *cart_command(char *command, bool trusted_notes, const char *current, char *restored);
bool cart_trusted(unsigned kind, const uint8_t *pin);
bool cart_package(unsigned kind, Package *package, uint8_t *pin);
void cart_read_note(char *text);
bool cart_save_note(const char *text);
bool cart_save_records(void);
// Only the app manager binds an installed package to this volatile record.
AppRecord *cart_database(const char *id);
bool cart_database_trusted(const char *id, const uint8_t *pin);
const uint8_t *cart_database_page(const AppRecord *db, unsigned page);
bool cart_save_database(AppRecord *db, unsigned page, const uint8_t *rows);
bool cart_save_preferences(bool (*save)(const uint8_t *));
