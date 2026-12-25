cmake_minimum_required(VERSION 3.22)

set(IDF_TARGET esp32s3 CACHE STRING "Tasc emulator target")
if(NOT IDF_TARGET STREQUAL "esp32s3")
    message(FATAL_ERROR "The initial Tasc emulator targets esp32s3 only")
endif()
set(SDKCONFIG "${CMAKE_BINARY_DIR}/sdkconfig" CACHE FILEPATH "Generated ESP-IDF configuration")
# IDF keeps previous defaults in generated configurations. Upgrade only the
# old Tasc values in this build's own cache, preserving all other settings.
if(SDKCONFIG STREQUAL "${CMAKE_BINARY_DIR}/sdkconfig" AND EXISTS "${SDKCONFIG}")
    file(READ "${SDKCONFIG}" config)
    if(config MATCHES "Automatically generated file" AND config MATCHES "\nCONFIG_ESP_MAIN_TASK_STACK_SIZE=(6144|32768|24576)\n")
        set(old_stack "${CMAKE_MATCH_1}")
        if(NOT EXISTS "${SDKCONFIG}.pre-organizer")
            file(COPY_FILE "${SDKCONFIG}" "${SDKCONFIG}.pre-organizer")
        endif()
        foreach(key CONFIG_ESP_MAIN_TASK_STACK_SIZE CONFIG_MAIN_TASK_STACK_SIZE)
            string(REPLACE "\n${key}=${old_stack}\n" "\n${key}=40960\n" config "${config}")
        endforeach()
        file(WRITE "${SDKCONFIG}" "${config}")
    endif()
    if(config MATCHES "Automatically generated file" AND
       config MATCHES "\n# default:\n# CONFIG_SPIRAM is not set\n" AND
       config MATCHES "\n# default:\n# CONFIG_MBEDTLS_NIST_KW_C is not set\n")
        if(NOT EXISTS "${SDKCONFIG}.pre-media")
            file(COPY_FILE "${SDKCONFIG}" "${SDKCONFIG}.pre-media")
        endif()
        foreach(key CONFIG_SPIRAM CONFIG_MBEDTLS_NIST_KW_C)
            string(REPLACE "# default:\n# ${key} is not set\n" "${key}=y\n" config "${config}")
        endforeach()
        file(WRITE "${SDKCONFIG}" "${config}")
    endif()
    # Migrate only the generated single-app default. Custom tables are
    # user-owned, and their compatibility is checked by the launcher.
    if(config MATCHES "Automatically generated file" AND
       config MATCHES "\n# default:\nCONFIG_PARTITION_TABLE_SINGLE_APP=y\n" AND
       config MATCHES "\n# default:\n# CONFIG_PARTITION_TABLE_CUSTOM is not set\n" AND
       config MATCHES "\nCONFIG_PARTITION_TABLE_CUSTOM_FILENAME=\"partitions.csv\"\n" AND
       config MATCHES "\nCONFIG_PARTITION_TABLE_FILENAME=\"partitions_singleapp.csv\"\n")
        if(NOT EXISTS "${SDKCONFIG}.pre-apps")
            file(COPY_FILE "${SDKCONFIG}" "${SDKCONFIG}.pre-apps")
        endif()
        string(REPLACE "CONFIG_PARTITION_TABLE_SINGLE_APP=y\n"
            "# CONFIG_PARTITION_TABLE_SINGLE_APP is not set\n" config "${config}")
        string(REPLACE "# default:\n# CONFIG_PARTITION_TABLE_CUSTOM is not set\n"
            "CONFIG_PARTITION_TABLE_CUSTOM=y\n" config "${config}")
        string(REPLACE "CONFIG_PARTITION_TABLE_FILENAME=\"partitions_singleapp.csv\""
            "CONFIG_PARTITION_TABLE_FILENAME=\"partitions.csv\"" config "${config}")
        file(WRITE "${SDKCONFIG}" "${config}")
    endif()
endif()
set(TASC_CORE "rust" CACHE STRING "Tasc system core")
set_property(CACHE TASC_CORE PROPERTY STRINGS rust tinygo)
if(NOT TASC_CORE STREQUAL "rust" AND NOT TASC_CORE STREQUAL "tinygo")
    message(FATAL_ERROR "TASC_CORE must be rust or tinygo")
endif()
# Keep board settings and generated files in a distinct build directory.
set(TASC_BOARD "qemu" CACHE STRING "qemu, tdeck-pro-v10 or tdeck-pro-v11")
if(NOT TASC_BOARD MATCHES "^(qemu|tdeck-pro-v10|tdeck-pro-v11)$")
    message(FATAL_ERROR "Select a supported TASC_BOARD revision")
endif()
option(TASC_UART_FIXTURE "Run a board image under QEMU with UART0 instead of USB" OFF)
if(TASC_UART_FIXTURE)
    if(TASC_BOARD STREQUAL "qemu" OR NOT CMAKE_BINARY_DIR MATCHES "-fixture$")
        message(FATAL_ERROR "UART board tests require a separate *-fixture build directory")
    endif()
    set(SDKCONFIG_DEFAULTS "sdkconfig.defaults;sdkconfig.tdeck")
elseif(NOT TASC_BOARD STREQUAL "qemu")
    # Keep one set of common defaults without selecting two primary consoles.
    set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/sdkconfig.defaults")
    file(READ "${CMAKE_CURRENT_SOURCE_DIR}/sdkconfig.defaults" defaults)
    string(REPLACE "CONFIG_ESP_CONSOLE_UART_DEFAULT=y" "CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG=y" defaults "${defaults}")
    file(CONFIGURE OUTPUT "${CMAKE_BINARY_DIR}/sdkconfig.usb" CONTENT "${defaults}" @ONLY)
    set(SDKCONFIG_DEFAULTS "${CMAKE_BINARY_DIR}/sdkconfig.usb;sdkconfig.tdeck")
    # Upgrade only the original generated UART0 choice, including its legacy
    # alias. The compile-time guard rejects any other non-USB configuration.
    if(SDKCONFIG STREQUAL "${CMAKE_BINARY_DIR}/sdkconfig" AND EXISTS "${SDKCONFIG}")
        file(READ "${SDKCONFIG}" config)
        if(config MATCHES "Automatically generated file" AND
           config MATCHES "\nCONFIG_ESP_CONSOLE_UART_DEFAULT=y\n" AND
           config MATCHES "\n# CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG is not set\n" AND
           config MATCHES "\nCONFIG_ESP_CONSOLE_SECONDARY_NONE=y\n")
            if(NOT EXISTS "${SDKCONFIG}.pre-usb")
                file(COPY_FILE "${SDKCONFIG}" "${SDKCONFIG}.pre-usb")
            endif()
            string(REPLACE "CONFIG_ESP_CONSOLE_UART_DEFAULT=y" "# CONFIG_ESP_CONSOLE_UART_DEFAULT is not set" config "${config}")
            string(REPLACE "CONFIG_CONSOLE_UART_DEFAULT=y" "# CONFIG_CONSOLE_UART_DEFAULT is not set" config "${config}")
            string(REPLACE "# CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG is not set" "CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG=y" config "${config}")
            file(WRITE "${SDKCONFIG}" "${config}")
        endif()
    endif()
endif()
set(PROJECT_VER "0.1.0-dev")
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
idf_build_set_property(MINIMAL_BUILD ON)
project(tasc)
