#!/bin/sh
# SPDX-License-Identifier: MPL-2.0
# Run in the pinned firmware image. No libc, network, guest apps or Core ABI.
set -eu
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
tinygo clang -isystem /opt/tinygo/lib/clang/include --target=wasm32 -std=c17 -Wall -Wextra -Werror -pedantic -Oz -ffreestanding -nostdlib -c main/ui.c -o "$out/ui.o"
tinygo wasm-ld --no-entry --export=ui_input --export=ui_system --export=ui_notes --export=ui_frame --export-memory \
  --export=ui_sheet --export=ui_language --export=ui_calendar --export=ui_reminder --export=ui_pending --export=ui_clock \
  --export=ui_launcher --export=ui_widgets --export=ui_device --export=ui_finder --export=ui_power --export=ui_sleep --export=ui_timer --export=ui_adjust --export=ui_settings \
    -z stack-size=4096 --initial-memory=65536 --max-memory=65536 --strip-all "$out/ui.o" -o "$out/ui.wasm"
case "${1:-}" in
    --update) install -m 644 "$out/ui.wasm" /simulator/wasm/ui.wasm ;;
    '') cmp "$out/ui.wasm" /simulator/wasm/ui.wasm ;;
    *) echo 'Usage: sh test/ui-wasm.sh [--update]' >&2; exit 2 ;;
esac
