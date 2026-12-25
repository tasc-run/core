// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdint.h>
#include <stdbool.h>

// Each guest sees a filtered copy. The host owns the durable UTC records.
enum { ORG_SLOTS = 32, ORG_RECORD = 96, ORG_BYTES = 3072, ORG_MAIL = 4096,
       ORG_LINES = 3328, ORG_PREFS = 112 };
enum { ORG_MENU, ORG_APP, ORG_SETTINGS, ORG_INBOX, ORG_CONSENT, ORG_ERROR, ORG_GRANTS };
uint8_t *org_records(void);
uint8_t *org_preferences(void);
uint8_t *org_mail(void);
uint8_t *org_text(void);
const char *org_title(void);
unsigned org_stamp(void);
unsigned org_due(void);
unsigned org_count(void);
unsigned org_page(void);
unsigned org_mode(void);
unsigned org_focus(void);
unsigned org_wake(void);
unsigned org_language(void);
unsigned org_reset(unsigned ready);
void org_read_only(void);
unsigned org_time(unsigned utc, unsigned seconds);
// target 0 launcher, 1..3 guest, 4 notifications, 5 settings, 6 current package.
void org_open(unsigned target);
unsigned org_action(unsigned action);

// Host ports. The guest cannot supply its own package identity or grants.
int org_offset(unsigned utc);
int org_world(unsigned index, unsigned utc);
int org_launch(unsigned kind, uint8_t *pin);
int org_dispatch(unsigned action, uint8_t *mail);
int org_commit(unsigned preferences);
