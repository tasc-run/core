#!/bin/sh
# SPDX-License-Identifier: MPL-2.0
set -eu
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
run_suite() {
    "${CC:-cc}" -std=c17 -Wall -Wextra -Werror -pedantic -Imain -DEXPECTED_ID="$1" \
        main/shell.c main/screen.c test/shell_test.c "$out/$2.a" -lpthread -ldl -lm -o "$out/check"
    "$out/check"
}
rustc --edition 2021 --test cores/rust/lib.rs -o "$out/rust-tests"
"$out/rust-tests"
cargo build --manifest-path cores/rust/Cargo.toml --release --locked --offline --target-dir "$out"
cp "$out/release/libtasc_core.a" "$out/rust.a"
run_suite 1 rust
(cd cores/tinygo && go test ./...)
cp cores/tinygo/core.go test/host_go.go "$out/"
(cd "$out" && CGO_ENABLED=1 go build -buildmode=c-archive -o tinygo.a core.go host_go.go)
run_suite 2 tinygo
