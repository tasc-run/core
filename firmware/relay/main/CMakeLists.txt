# SPDX-License-Identifier: MPL-2.0
idf_component_register(SRCS "relay.c" INCLUDE_DIRS "../../main" PRIV_REQUIRES esp_driver_uart esp_timer)
set(archive "${CMAKE_CURRENT_LIST_DIR}/../../build/${TASC_CORE}/native/${TASC_CORE}/libtasc_core.a")
if(NOT EXISTS "${archive}")
    message(FATAL_ERROR "Build the corresponding Core firmware before the relay")
endif()
target_link_libraries(${COMPONENT_LIB} PRIVATE "${archive}")
