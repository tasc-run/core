// SPDX-License-Identifier: MPL-2.0
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef enum { PANEL_ERROR = -1, PANEL_SKIP, PANEL_FULL, PANEL_REGION } PanelUpdate;

// Caller owns and zero-initializes this descriptor. Keep geometry and buffer
// fixed for its lifetime. Each scanline starts on a byte boundary.
typedef struct {
    unsigned width, height, bits, pitch_um, rotation;
    unsigned ink, paper, budget;
    uint8_t *buffer;
    size_t capacity;

    // Last refresh rectangle in panel coordinates, then the fitted viewport.
    unsigned x, y, w, h;
    unsigned left, top, fit_w, fit_h;
    unsigned source_w, source_h, partials;
    bool valid;
} Panel;

// Source is one bit per logical pixel, MSB first. Output is packed grayscale
// (1, 2, 4 or 8 bits, MSB first) or RGB565 (16 bits, high byte first).
// The source and destination must not overlap. Force after wake or a palette
// change, and after a failed transfer to the physical controller.
PanelUpdate panel_present(Panel *p, const uint8_t *source, size_t length,
                          unsigned width, unsigned height, bool force);

// Inverse tap mapping. UINT32_MAX means outside the fitted viewport.
// Otherwise x occupies the low 16 bits and y the high 16 bits.
uint32_t panel_point(const Panel *p, unsigned x, unsigned y);
unsigned panel_ppi(const Panel *p);
