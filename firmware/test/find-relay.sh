#!/bin/sh
# SPDX-License-Identifier: MPL-2.0
# Run after both engine archives have been built. All I/O is inside QEMU.
set -eu
cd "$(dirname "$0")/.."
for core in rust tinygo; do
  out="/project/build/relay"
  if [ "$core" = tinygo ]; then out="$out-tinygo"; fi
  idf.py -C relay -B "$out" "-DTASC_CORE=$core" build
  node /emulator/relay-smoke.mjs "$out"
done
