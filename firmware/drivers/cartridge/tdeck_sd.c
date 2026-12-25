// SPDX-License-Identifier: MPL-2.0
#include "tdeck_sd.h"
#include "driver/gpio.h"
#include "driver/sdspi_host.h"
#include "driver/spi_master.h"
#include "esp_vfs_fat.h"
#include "sdmmc_cmd.h"

// LILYGO T-Deck Pro V1.0 and V1.1 only. See README for the two pinned
// schematic/firmware references. No SD-specific power or detect line.
enum {
    SD_CS = 48, EPD_CS = 34, RADIO_CS = 3,
    BUS_CLK = 36, BUS_MOSI = 33, BUS_MISO = 47,
};
static sdmmc_card_t *card;
static bool owns_bus;

static bool deselect(gpio_num_t pin)
{
    return gpio_set_level(pin, 1) == ESP_OK &&
           gpio_set_direction(pin, GPIO_MODE_OUTPUT) == ESP_OK;
}

bool tdeck_sd_unmount(void)
{
    if (card) {
        // IDF may have already freed the card when final VFS cleanup fails.
        sdmmc_card_t *previous = card;
        card = NULL;
        if (esp_vfs_fat_sdcard_unmount(TDECK_SD_ROOT, previous) != ESP_OK) return false;
    }
    if (owns_bus) {
        if (spi_bus_free(SPI2_HOST) != ESP_OK) return false;
        owns_bus = false;
    }
    return true;
}

bool tdeck_sd_mount(TdeckSdBoard revision)
{
#if !defined(CONFIG_IDF_TARGET_ESP32S3) || defined(CONFIG_SPIRAM_MODE_OCT) || defined(CONFIG_ESPTOOLPY_OCT_FLASH)
    // GPIO33–37 cannot be shared with external octal memory on this target.
    return false;
#endif
    if (card || owns_bus || (revision != TDECK_PRO_V10 && revision != TDECK_PRO_V11))
        return false;
    spi_bus_config_t bus = {
        .mosi_io_num = BUS_MOSI, .miso_io_num = BUS_MISO, .sclk_io_num = BUS_CLK,
        .quadwp_io_num = -1, .quadhd_io_num = -1, .max_transfer_sz = 4096,
    };
    if (spi_bus_initialize(SPI2_HOST, &bus, SPI_DMA_CH_AUTO) != ESP_OK) return false;
    owns_bus = true;
    if (!deselect(EPD_CS) || !deselect(RADIO_CS) || !deselect(SD_CS)) {
        tdeck_sd_unmount();
        return false;
    }
    sdmmc_host_t host = SDSPI_HOST_DEFAULT();
    host.slot = SPI2_HOST;
    host.max_freq_khz = 4000; // conservative starting point on this shared bus
    sdspi_device_config_t slot = SDSPI_DEVICE_CONFIG_DEFAULT();
    slot.host_id = SPI2_HOST;
    slot.gpio_cs = SD_CS;
    const esp_vfs_fat_mount_config_t config = { .format_if_mount_failed = false, .max_files = 4 };
    sdmmc_card_t *mounted = NULL;
    if (esp_vfs_fat_sdspi_mount(TDECK_SD_ROOT, &host, &slot, &config, &mounted) != ESP_OK) {
        tdeck_sd_unmount();
        return false;
    }
    card = mounted;
    return true;
}
