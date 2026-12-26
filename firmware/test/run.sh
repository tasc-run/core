#!/bin/sh
# SPDX-License-Identifier: MPL-2.0
set -eu
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
"${CC:-cc}" -std=c17 -Wall -Wextra -Werror -pedantic drivers/cartridge/media_file.c \
    drivers/cartridge/media_file_test.c -o "$out/media"
"$out/media"
"${CC:-cc}" -std=c17 -Wall -Wextra -Werror -pedantic drivers/radio/sx1262.c test/radio_test.c -o "$out/radio"
"$out/radio"
if [ -n "${IDF_PATH:-}" ] && [ -f /project/test/media_crypto.c ] && [ -f /simulator/secure.ts ]; then
    sh test/media_crypto.sh
fi
run_suite() {
    "${CC:-cc}" -std=c17 -Wall -Wextra -Werror -pedantic -Imain -DEXPECTED_ID="$1" \
        main/shell.c main/finder.c main/organizer.c test/organizer_stubs.c main/calendar.c main/screen.c main/ui.c main/panel.c main/capabilities.c main/peripherals.c drivers/gnss/nmea.c test/shell_test.c "$out/$2.a" -lpthread -ldl -lm -o "$out/check"
    "$out/check"
    "${CC:-cc}" -std=c17 -Wall -Wextra -Werror -pedantic -Imain \
        main/capabilities.c main/peripherals.c drivers/gnss/nmea.c test/peripherals_test.c "$out/$2.a" -lpthread -ldl -lm -o "$out/peripherals"
    "$out/peripherals"
    "${CC:-cc}" -std=c17 -Wall -Wextra -Werror -pedantic -Imain \
        main/capabilities.c main/peripherals.c drivers/gnss/nmea.c test/receiver_test.c "$out/$2.a" -lpthread -ldl -lm -o "$out/receiver"
    "$out/receiver"
    "${CC:-cc}" -std=c17 -Wall -Wextra -Werror -pedantic -Imain \
        main/organizer.c test/organizer_test.c "$out/$2.a" -lpthread -ldl -lm -o "$out/organizer"
    "$out/organizer"
}
rustc --edition 2021 --test cores/rust/lib.rs -o "$out/rust-tests"
"$out/rust-tests"
cargo build --manifest-path cores/rust/Cargo.toml --release --locked --offline --target-dir "$out"
cp "$out/release/libtasc_core.a" "$out/rust.a"
run_suite 1 rust
(cd cores/tinygo && go test ./...)
cp cores/tinygo/core.go cores/tinygo/zones.bin test/host_go.go "$out/"
(cd "$out" && CGO_ENABLED=1 go build -buildmode=c-archive -o tinygo.a core.go host_go.go)
run_suite 2 tinygo

# The firmware container includes GNU ld and the pinned interpreter. Link the
# same module bytes against fake storage to exercise I/O failures off device.
if [ -n "${WASM3_ROOT:-}" ]; then
    sh test/ui-wasm.sh
    sh test/organizer-wasm.sh
    sh test/panel-wasm.sh
    node apps/pack.mjs bundle "$out"
    (cd "$out" && ld -r -b binary rust.tasc go.tasc -o guests.o)
    src="$WASM3_ROOT/source"
    "${CC:-cc}" -std=gnu17 -Os -I"$SQLITE_ROOT" -c main/sqlite_build.c -o "$out/sqlite.o"
    "${CC:-cc}" -std=gnu17 -Wall -Wextra -Werror -Imain -I"$SQLITE_ROOT" -c main/app_db.c -o "$out/db.o"
    "${CC:-cc}" -std=gnu17 -Wall -Wextra -Werror -Imain -I"$SQLITE_ROOT" -c main/app_pager.c -o "$out/pager.o"
    "${CC:-cc}" -std=gnu17 -Imain test/app_db_test.c "$out/db.o" "$out/pager.o" "$out/sqlite.o" -lm -o "$out/db-test"
    "$out/db-test"
    "${CC:-cc}" -std=gnu17 -Wall -Wextra -Werror -Itest/stubs -Imain \
        main/app_store.c test/db_store_test.c "$out/db.o" "$out/pager.o" "$out/sqlite.o" -lm -o "$out/db-store"
    "$out/db-store"
    for core in rust tinygo; do
        "${CC:-cc}" -std=gnu17 -Wall -Wextra -Werror -Itest/stubs -Imain -I"$SQLITE_ROOT" \
            main/organizer_store.c test/organizer_store_test.c "$out/db.o" "$out/pager.o" "$out/sqlite.o" \
            "$out/$core.a" -Wl,-z,noexecstack -lpthread -ldl -lm -o "$out/organizer-$core"
        "$out/organizer-$core"
    done
    "${CC:-cc}" -std=gnu17 -O2 -Imain -I"$src" -I"$out" -DESP32 -DM3_IN_IRAM -DM3_HAS_TAIL_CALL=0 \
        -Dd_m3HasGasMetering=1 -Dd_m3MaxNativeStack=32768 \
        test/notes_vm_test.c main/app_manager.c main/notes_vm.c main/package.c main/cartridge.c main/organizer.c "$out/guests.o" "$src"/m3_*.c \
        main/capabilities.c main/peripherals.c drivers/gnss/nmea.c "$out/db.o" "$out/pager.o" "$out/sqlite.o" "$out/rust.a" -Wl,-z,noexecstack -lpthread -ldl -lm -o "$out/notes-vm"
    "$out/notes-vm"
fi
