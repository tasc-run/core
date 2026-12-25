#!/bin/sh
# SPDX-License-Identifier: MPL-2.0
set -eu
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
tinygo clang -isystem /opt/tinygo/lib/clang/include --target=wasm32 -std=c17 -Wall -Wextra -Werror -pedantic -Oz -ffreestanding -nostdlib -c main/organizer.c -o "$out/service.o"
tinygo wasm-ld --no-entry --export-all --allow-undefined --export-memory \
    -z stack-size=4096 --initial-memory=65536 --max-memory=65536 --strip-all "$out/service.o" -o "$out/organizer.wasm"
case "${1:-}" in
    --update) install -m 644 "$out/organizer.wasm" /simulator/wasm/organizer.wasm ;;
    '') cmp "$out/organizer.wasm" /simulator/wasm/organizer.wasm ;;
    *) exit 2 ;;
esac
