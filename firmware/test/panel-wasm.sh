#!/bin/sh
# SPDX-License-Identifier: MPL-2.0
# Built in the same pinned image as the native UI renderer.
set -eu
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
tinygo clang -isystem /opt/tinygo/lib/clang/include --target=wasm32 -std=c17 -Wall -Wextra -Werror -pedantic -Oz -ffreestanding -nostdlib -c main/panel.c -o "$out/panel.o"
tinygo wasm-ld --no-entry --export=panel_base --export=panel_setup --export=panel_draw \
  --export=panel_info --export=panel_tap --export=panel_density --export-memory \
  -z stack-size=4096 --initial-memory=65536 --max-memory=33554432 --strip-all "$out/panel.o" -o "$out/panel.wasm"
case "${1:-}" in
    --update) install -m 644 "$out/panel.wasm" /simulator/wasm/panel.wasm ;;
    '') cmp "$out/panel.wasm" /simulator/wasm/panel.wasm ;;
    *) echo 'Usage: sh test/panel-wasm.sh [--update]' >&2; exit 2 ;;
esac
