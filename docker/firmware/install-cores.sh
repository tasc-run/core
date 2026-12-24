#!/bin/bash
# SPDX-License-Identifier: MPL-2.0
set -euo pipefail

# SHA-256 values from the esp-rs/rust-build and tinygo-org/tinygo release
# manifests and go.dev/dl. Never select a release by the host CPU at runtime.
arch=$1
case "$arch" in
    arm64)
        host=aarch64-unknown-linux-gnu
        rust_sha=1e237827c10d1307ba7f3c58362dfdb78e31066a8d247e864136439b80497559
        go_sha=6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb
        tinygo_sha=20884c786bd891a6dc7f195d9fd71ddf2a9554039a039d9d5b986667cfb81576
        ;;
    amd64)
        host=x86_64-unknown-linux-gnu
        rust_sha=5a9fad3e2f842dd72719e47e38d58d76dfb8e26074c641083e02d7f66a340a0c
        go_sha=174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91
        tinygo_sha=a8557e525b8b125b02ca52b6ece5ec3bd9bda8e6d9a04321a3b3a9c5c82bc8a8
        ;;
    *) echo "Unsupported firmware build architecture: $arch" >&2; exit 1 ;;
esac

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
fetch() {
    curl --proto '=https' --proto-redir '=https' -fsSL --retry 4 -o "$1" "$2"
    echo "$3  $1" | sha256sum --check
}

esp=https://github.com/esp-rs/rust-build/releases/download/v1.100.0.0
fetch rust.tar.xz "$esp/rust-1.100.0.0-$host.tar.xz" "$rust_sha" &
rust_job=$!
fetch src.tar.xz "$esp/rust-src-1.100.0.0.tar.xz" bec4a2e7d914c237391f9dda1f530975d92fda6fb15b3c7ccc3053cb116f9d4e &
src_job=$!
fetch go.tar.gz "https://go.dev/dl/go1.27.5.linux-$arch.tar.gz" "$go_sha" &
go_job=$!
fetch tinygo.tar.gz "https://github.com/tinygo-org/tinygo/releases/download/v0.45.0/tinygo0.45.0.linux-$arch.tar.gz" "$tinygo_sha" &
tinygo_job=$!

wait "$rust_job"
wait "$src_job"
mkdir -p /opt/rust
tc=rust-nightly-$host
tar -xJf rust.tar.xz -C /opt/rust --strip-components=2 \
    "$tc/rustc" "$tc/cargo" "$tc/rust-std-$host"
tar -xJf src.tar.xz -C /opt/rust --strip-components=2 rust-src-nightly/rust-src
rustc --version
# Cargo resolves build-std's dependencies from Rust's own lockfile. Populate
# the shared cache now so that no project build requires network access.
mkdir probe
printf '[package]\nname="probe"\nversion="0.0.0"\nedition="2021"\n[lib]\npath="lib.rs"\n' >probe/Cargo.toml
echo '#![no_std]' >probe/lib.rs
cargo build --manifest-path probe/Cargo.toml -Zbuild-std=core --target xtensa-esp32s3-none-elf --release

wait "$go_job"
wait "$tinygo_job"
tar -xzf go.tar.gz -C /opt go/bin go/lib go/pkg go/src go/VERSION go/go.env go/LICENSE
tar -xzf tinygo.tar.gz -C /opt tinygo/bin/tinygo tinygo/src tinygo/targets tinygo/lib/clang
tinygo version
