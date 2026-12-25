#!/bin/sh
# SPDX-License-Identifier: MPL-2.0
set -eu
cd "$(dirname "$0")"/..
src="$WASM3_ROOT/source"
out=$(mktemp)
trap 'rm -f "$out"' EXIT
cc -std=gnu17 -O2 -I"$src" -DESP32 -DM3_IN_IRAM -DM3_HAS_TAIL_CALL=0 \
  -Dd_m3HasGasMetering=1 -Dd_m3MaxNativeStack=32768 organizer/test-vm.c "$src"/m3_*.c -lm -o "$out"
for app in calendar tasks clock; do "$out" "$app/dist/$app.tasc"; done
