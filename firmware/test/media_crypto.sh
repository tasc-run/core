#!/bin/sh
# SPDX-License-Identifier: MPL-2.0
# Inside the workspace firmware container. Use the same TF-PSA implementation
# as the target and the simulator's actual Web Crypto module. No downloads.
set -eu
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
cd "$IDF_PATH/components/mbedtls/mbedtls/tf-psa-crypto"
# The Espressif fork imports two hardware port aliases by their public names.
# Host tests use the bundled CPU implementations, without the ESP peripheral.
mkdir -p "$out/compat/mbedtls" "$out/core"
for name in bignum ecp; do
    printf '#include "mbedtls/private/%s.h"\n' "$name" >"$out/compat/mbedtls/$name.h"
done
cmake -S . -B "$out/build" -GNinja -DENABLE_PROGRAMS=OFF -DENABLE_TESTING=OFF \
    -DGEN_FILES=OFF -DTF_PSA_CRYPTO_FATAL_WARNINGS=OFF \
    -DCMAKE_C_FLAGS="-I$out/compat -I$PWD/drivers/builtin/include"
cmake --build "$out/build" -j 2
gcc -std=c17 -Wall -Wextra -pedantic -Werror -Iinclude -Idrivers/builtin/include \
    -I"$out/compat" -I/project/main /project/main/media_crypto.c /project/test/media_crypto.c \
    "$out/build/core/libtfpsacrypto.a" -o "$out/check"
# Keep the firmware and simulator source mounts read-only.
ln -s /simulator "$out/core/simulator"
mkdir -p "$out/core/firmware/test"
cp /project/test/media_crypto.ts.in "$out/core/firmware/test/media_crypto.ts"
node "$out/core/firmware/test/media_crypto.ts" "$out/check"
