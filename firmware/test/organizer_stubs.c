// SPDX-License-Identifier: MPL-2.0
#include "organizer.h"
int org_launch(unsigned kind, uint8_t *pin) { (void)kind; (void)pin; return 0; }
int org_dispatch(unsigned action, uint8_t *mail) { (void)action; (void)mail; return -1; }
int org_commit(unsigned preferences) { (void)preferences; return 0; }
