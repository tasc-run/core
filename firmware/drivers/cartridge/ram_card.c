// SPDX-License-Identifier: MPL-2.0
#include "ram_card.h"
#include "diskio_impl.h"
#include "esp_heap_caps.h"
#include "esp_vfs_fat.h"
#include <string.h>

// The emulated card and its FAT are discarded on unmount or reset. Data in
// TASC.SEC, TASC.NEW and TASC.BAK passes through the same file driver as SD.
enum { SECTOR = 512, SECTORS = 9728 * 1024 / SECTOR };
static BYTE *ram;
static BYTE drive = FF_DRV_NOT_USED;
static char volume[] = "0:";
static bool registered;

static DSTATUS status(BYTE id)
{
    return ram && drive == id ? 0 : STA_NOINIT;
}

static DRESULT read_sectors(BYTE id, BYTE *dst, uint32_t sector, UINT count)
{
    if (status(id)) return RES_NOTRDY;
    if (!dst || !count || sector >= SECTORS || count > SECTORS - sector) return RES_PARERR;
    memcpy(dst, ram + sector * SECTOR, count * SECTOR);
    return RES_OK;
}

static DRESULT write_sectors(BYTE id, const BYTE *src, uint32_t sector, UINT count)
{
    if (status(id)) return RES_NOTRDY;
    if (!src || !count || sector >= SECTORS || count > SECTORS - sector) return RES_PARERR;
    memcpy(ram + sector * SECTOR, src, count * SECTOR);
    return RES_OK;
}

static DRESULT control(BYTE id, BYTE command, void *data)
{
    if (status(id)) return RES_NOTRDY;
    if (command == CTRL_SYNC || command == CTRL_TRIM) return RES_OK;
    if (!data) return RES_PARERR;
    switch (command) {
        case GET_SECTOR_COUNT: *(LBA_t *)data = SECTORS; return RES_OK;
        case GET_SECTOR_SIZE:  *(WORD *)data = SECTOR; return RES_OK;
        case GET_BLOCK_SIZE:   *(DWORD *)data = 1; return RES_OK;
        default: return RES_PARERR;
    }
}

static const ff_diskio_impl_t operations = {
    .init = status, .status = status, .read = read_sectors, .write = write_sectors, .ioctl = control,
};

bool ram_card_unmount(void)
{
    if (!ram) return true;
    if (registered) {
        if (f_unmount(volume) != FR_OK || esp_vfs_fat_unregister_path(RAM_CARD_ROOT) != ESP_OK)
            return false;
        registered = false;
    }
    ff_diskio_unregister(drive);
    drive = FF_DRV_NOT_USED;
    heap_caps_free(ram);
    ram = NULL;
    return true;
}

bool ram_card_mount(void)
{
    BYTE slot;
    if (ram || ff_diskio_get_drive(&slot) != ESP_OK || slot >= FF_VOLUMES || slot > 9)
        return false;
#if FF_MULTI_PARTITION
    // Fail closed on any custom logical-to-physical mapping. In particular
    // f_mkfs must never resolve to an existing flash or microSD drive.
    if (VolToPart[slot].pd != slot || VolToPart[slot].pt) return false;
#endif
    ram = heap_caps_calloc(SECTORS, SECTOR, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (!ram) return false;
    drive = slot;
    volume[0] = (char)('0' + drive);
    ff_diskio_register(drive, &operations);
    const esp_vfs_fat_conf_t config = {
        .base_path = RAM_CARD_ROOT, .fat_drive = volume, .max_files = 4,
    };
    FATFS *fs = NULL;
    registered = esp_vfs_fat_register(&config, &fs) == ESP_OK;
    if (registered) {
        const MKFS_PARM options = { .fmt = FM_FAT | FM_SFD, .n_fat = 2 };
        BYTE work[FF_MAX_SS];
        // Verify dispatch through FatFs before writing a single sector.
        if (disk_status(drive) == 0 &&
            f_mkfs(volume, &options, work, sizeof work) == FR_OK &&
            f_mount(fs, volume, 1) == FR_OK) return true;
    }
    ram_card_unmount();
    return false;
}
