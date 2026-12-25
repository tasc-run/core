# Cartridge storage drivers

Experimental. The hardware path targets the LILYGO T-Deck Pro V1.0 and V1.1. No physical SD card, display or radio has been validated.

## Prepare a card

1. Use a disposable FAT16 or FAT32 microSD card for the first hardware test. Back up the card independently. The driver never formats a physical card.
2. Export a protected cartridge from [System Core](https://sim.tasc.run/core/?secure=1#cartridge-lab). Keep the cartridge code separate. Copy the complete encrypted `.tascart` file to the card root as `TASC.SEC` without changing the contents. Use a blank card or preserve the previous three files before replacing the medium.
3. Insert before boot. Select the matching board revision explicitly. The initial board driver requires exclusive startup access to SPI2. Open the cartridge read-only first. An incorrect recovery code must leave all three reserved files unchanged.
4. On a disposable image, save a test entry, eject, stop all shared-bus peripherals and unmount before removal. Copy `TASC.SEC` back as a `.tascart` file for a round trip through another simulator. Keep the last confirmed backup until the entry has been verified.

The root reserves three short FAT names. No partitioning, automatic migration or hot-plug detection is performed. A separate local device key protects private flash.

| Name | Recovery behavior |
| --- | --- |
| `TASC.SEC` | Active TASCSEC/1 image. An existing image that fails authentication blocks opening. |
| `TASC.NEW` | Encrypted staging file. Never opened as the active image. An interrupted write can leave this file. |
| `TASC.BAK` | Last confirmed image. Used when the primary is missing following an interrupted rename. Opening the backup does not modify the card. |

`media_file_open` authenticates the image using Core's verifier. Creation is separate and refuses occupied names. Readers get a borrowed file handle. Core serializes file operations and supplies a bounded encrypted stream. A commit flushes and syncs the staging file, checks the original authenticated image and validates the replacement before changing names. Rotation keeps a verified previous copy. Remount after a failed commit. If only a staging file remains or a primary fails authentication, preserve all files for offline recovery. Never assume that a missing primary implies a blank card.

These precautions address interrupted application-level writes. FAT metadata, flash translation and hardware write caching can still fail during a power cut. Authenticity does not detect a complete rollback. Test real power loss, bus contention, removal, full-card handling, restore and brownout behavior before trusting data.

## Physical path

The board definitions come from the [V1.0 factory pins](https://github.com/Xinyuan-LilyGO/T-Deck-Pro/blob/e3246046972716edd5f264a6047ba3572a851b23/examples/factory/utilities.h#L60-L86), [V1.1 factory pins](https://github.com/Xinyuan-LilyGO/T-Deck-Pro/blob/02b3e82a64926a1d9f907f3b5538a40d1e48795c/examples/factory/utilities.h#L55-L82) and [V1.1 schematic, page 6](https://wiki.lilygo.cc/products/t-deck-series/t-deck-pro/index/hardware/H693-H779-T-DeckPro-V1.1-25-09-15.pdf). Both revisions share SCK 36, MOSI 33 and MISO 47. The SD, e-paper and LoRa selects are GPIO 48, 34 and 3. No dedicated SD enable or card detection GPIO is assumed. The Pro MAX, T-Deck and T-Deck Plus are outside this mapping.

An explicit [radio status check](../gnss/) temporarily attaches the radio to this bus on an active volume. It removes the SPI device before returning.

The driver rejects unknown revisions, octal memory configurations and an already occupied SPI2 bus. Follow the [ESP-IDF shared SPI initialization order](https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/api-reference/peripherals/sdspi_share.html). Initialize the bus, hold all other selects high, and mount the card before any display or radio traffic. The initial ceiling is 4 MHz. Attach other devices after mounting and detach them before releasing SPI2.

## Local verification

The optional QEMU driver allocates a fresh 9.5 MiB PSRAM buffer. It binds a free FatFs drive with identity mapping to its own block callbacks, creates a disposable FAT volume there and mounts it at `/simcard`. No physical board initialization runs on this path. Both paths use the same file code. The simulated disk disappears at unmount or reset. The monitor persists confirmed encrypted saves outside the disposable disk. Eject before exporting the revised cartridge.

From this directory, compile the fault tests in a temporary location.

```sh
out=$(mktemp -d)
cc -std=c17 -Wall -Wextra -Werror -pedantic media_file.c media_file_test.c -o "$out/check"
"$out/check"
rm "$out/check"
rmdir "$out"
```

The fault suite uses a deterministic verifier to isolate transaction behavior. [Firmware crypto tests](../../test/media_crypto.sh) exercise the real encrypted envelope independently.
