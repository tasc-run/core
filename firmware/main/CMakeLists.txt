idf_component_register(SRCS "main.c" "media_crypto.c" "media_volume.c" "../drivers/cartridge/media_file.c" "secure_store.c" "calendar.c" "shell.c" "screen.c" "ui.c" "panel.c" "notes_vm.c" "package.c"
                            "app_manager.c" "cartridge.c" "app_store.c" "capabilities.c" "peripherals.c" "finder.c" "../drivers/gnss/nmea.c" "app_db.c" "organizer_store.c" "organizer.c" "app_pager.c" "sqlite_build.c"
                       INCLUDE_DIRS "."
                       PRIV_REQUIRES esp_driver_uart esp_driver_usb_serial_jtag esp_timer nvs_flash esp_app_format esp_system mbedtls esp_partition esp_psram fatfs sdmmc esp_driver_sdspi esp_driver_spi esp_driver_gpio)

if(TASC_UART_FIXTURE)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE TASC_UART_FIXTURE=1)
endif()

if(TASC_BOARD STREQUAL "qemu")
    target_sources(${COMPONENT_LIB} PRIVATE "../drivers/cartridge/ram_card.c")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE TASC_BOARD_REV=0)
elseif(TASC_BOARD STREQUAL "tdeck-pro-v10")
    target_sources(${COMPONENT_LIB} PRIVATE "../drivers/cartridge/tdeck_sd.c")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE TASC_BOARD_REV=1)
else()
    target_sources(${COMPONENT_LIB} PRIVATE "../drivers/cartridge/tdeck_sd.c")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE TASC_BOARD_REV=2)
endif()

if(NOT TASC_BOARD STREQUAL "qemu")
    target_sources(${COMPONENT_LIB} PRIVATE "../drivers/radio/sx1262.c")
    if(NOT TASC_UART_FIXTURE)
        target_sources(${COMPONENT_LIB} PRIVATE "../drivers/gnss/tdeck_gnss.c")
    endif()
endif()

if(CONFIG_ESP_MAIN_TASK_STACK_SIZE LESS 40960)
    message(FATAL_ERROR "WebAssembly needs the new stack defaults. Regenerate this build directory's sdkconfig.")
endif()

if(NOT EXISTS "$ENV{SQLITE_ROOT}/sqlite3.c")
    message(FATAL_ERROR "Build the firmware Docker image to obtain the pinned SQLite amalgamation.")
endif()
target_include_directories(${COMPONENT_LIB} PRIVATE "$ENV{SQLITE_ROOT}")
# Apply third-party warning policy to the amalgamation alone.
set_source_files_properties(sqlite_build.c PROPERTIES COMPILE_OPTIONS "-w")

set(vm "$ENV{WASM3_ROOT}/source")
if(NOT EXISTS "${vm}/wasm3.h")
    message(FATAL_ERROR "Use the firmware Docker image or set WASM3_ROOT to the pinned wasm3 checkout.")
endif()
add_subdirectory("${vm}" "${CMAKE_BINARY_DIR}/wasm3")
# Use the embedded defaults, with normal flash placement for interpreter code.
target_compile_definitions(m3 PUBLIC ESP32 M3_IN_IRAM M3_HAS_TAIL_CALL=0
    d_m3MaxNativeStack=32768 d_m3HasGasMetering=1)
target_compile_options(m3 PRIVATE -O2 -freorder-blocks)
target_link_libraries(${COMPONENT_LIB} PRIVATE m3)
# Route Wasm page growth only. Leave libc, SQLite and the PSA allocator alone.
target_link_options(${COMPONENT_LIB} INTERFACE "-Wl,--wrap=m3_Realloc_Impl")

set(apps "${CMAKE_CURRENT_LIST_DIR}/../apps")
set(packages "${CMAKE_BINARY_DIR}/apps")
set(pkg_inputs "${apps}/pack.mjs" "${apps}/package.ts" "${apps}/trusted.json"
    "${apps}/../drivers/device.ts" "${apps}/../drivers/device.h" "${apps}/../drivers/build.ts")
file(READ "${apps}/sha256.json" digests)
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${apps}/sha256.json")
foreach(app rust go)
    set(binary "${apps}/${app}.wasm")
    set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${binary}")
    file(SHA256 "${binary}" digest)
    string(JSON expected GET "${digests}" "${app}.wasm")
    if(NOT digest STREQUAL expected)
        message(FATAL_ERROR "Unexpected ${app}.wasm digest. Check the Notes bundle.")
    endif()
    list(APPEND pkg_inputs "${binary}" "${apps}/${app}.json")
endforeach()
add_custom_command(OUTPUT "${packages}/rust.tasc" "${packages}/go.tasc" "${packages}/trusted.h"
    COMMAND node "${apps}/../drivers/build.ts"
    COMMAND node "${apps}/pack.mjs" bundle "${packages}"
    DEPENDS ${pkg_inputs}
    COMMENT "Packing approved Tasc apps"
    VERBATIM)
add_custom_target(tasc_packages DEPENDS "${packages}/trusted.h")
add_dependencies(${COMPONENT_LIB} tasc_packages)
target_include_directories(${COMPONENT_LIB} PRIVATE "${packages}")
foreach(app rust go)
    target_add_binary_data(${COMPONENT_LIB} "${packages}/${app}.tasc" BINARY)
endforeach()

set(cores "${CMAKE_CURRENT_LIST_DIR}/../cores")
set(archive "${CMAKE_BINARY_DIR}/native/${TASC_CORE}/libtasc_core.a")
if(TASC_CORE STREQUAL "rust")
    target_compile_definitions(${COMPONENT_LIB} PRIVATE TASC_EXPECTED_CORE=CORE_RUST)
    set(inputs "${cores}/rust/lib.rs" "${cores}/rust/Cargo.toml" "${cores}/rust/Cargo.lock")
else()
    target_compile_definitions(${COMPONENT_LIB} PRIVATE TASC_EXPECTED_CORE=CORE_TINYGO)
    set(inputs "${cores}/tinygo/core.go" "${cores}/tinygo/go.mod")
endif()
add_custom_command(OUTPUT "${archive}"
    COMMAND node "${cores}/build.mjs" "${TASC_CORE}" "${archive}"
    DEPENDS "${cores}/build.mjs" "${cores}/tinygo/zones.bin" "${CMAKE_CURRENT_LIST_DIR}/core.h" ${inputs}
    COMMENT "Compiling Tasc Core (${TASC_CORE}) for ESP32-S3"
    VERBATIM)
add_custom_target(tasc_native DEPENDS "${archive}")
add_dependencies(${COMPONENT_LIB} tasc_native)
target_link_libraries(${COMPONENT_LIB} PRIVATE "${archive}")
