// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stddef.h>
#include <stdint.h>

enum { PSA_SUCCESS, PSA_ALG_SHA_256 };
typedef struct { uint8_t digest[32]; size_t size; } psa_hash_operation_t;
#define PSA_HASH_OPERATION_INIT {0}
int psa_hash_setup(psa_hash_operation_t *, int);
int psa_hash_update(psa_hash_operation_t *, const uint8_t *, size_t);
int psa_hash_finish(psa_hash_operation_t *, uint8_t *, size_t, size_t *);
int psa_hash_abort(psa_hash_operation_t *);
int psa_hash_compute(int, const uint8_t *, size_t, uint8_t *, size_t, size_t *);
