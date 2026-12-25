// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdbool.h>

#define TDECK_SD_ROOT "/sdcard"
typedef enum { TDECK_SD_UNKNOWN = 0, TDECK_PRO_V10, TDECK_PRO_V11 } TdeckSdBoard;

// Physical boot only. Mount before EPD or LoRa initialization. Quiesce all
// shared SPI users and close the cartridge file before unmount.
bool tdeck_sd_mount(TdeckSdBoard revision);
bool tdeck_sd_unmount(void);
