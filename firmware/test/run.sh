#!/bin/sh
# SPDX-License-Identifier: MPL-2.0
set -eu
cd "$(dirname "$0")/.."
binary=$(mktemp)
trap 'unlink "$binary"' EXIT
"${CC:-cc}" -std=c17 -Wall -Wextra -Werror -pedantic -Imain \
    main/shell.c main/screen.c test/shell_test.c -o "$binary"
"$binary"
