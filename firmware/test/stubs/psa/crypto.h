// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stddef.h>
#include <stdint.h>

enum { PSA_SUCCESS, PSA_ALG_SHA_256 };
int psa_hash_compute(int, const uint8_t *, size_t, uint8_t *, size_t, size_t *);
