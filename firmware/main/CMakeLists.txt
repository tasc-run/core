idf_component_register(SRCS "main.c" "shell.c" "screen.c"
                       INCLUDE_DIRS "."
                       PRIV_REQUIRES esp_driver_uart nvs_flash esp_app_format esp_system)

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
    DEPENDS "${cores}/build.mjs" "${CMAKE_CURRENT_LIST_DIR}/core.h" ${inputs}
    COMMENT "Compiling Tasc Core (${TASC_CORE}) for ESP32-S3"
    VERBATIM)
add_custom_target(tasc_native DEPENDS "${archive}")
add_dependencies(${COMPONENT_LIB} tasc_native)
target_link_libraries(${COMPONENT_LIB} PRIVATE "${archive}")
