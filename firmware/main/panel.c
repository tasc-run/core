// SPDX-License-Identifier: MPL-2.0
#include "panel.h"

// Bound the products used by nearest-neighbor sampling on 32-bit targets.
enum { MAX_EDGE = 16384 };

unsigned panel_ppi(const Panel *p)
{
    return p && p->pitch_um && p->pitch_um <= 65535 ?
        (25400u + p->pitch_um / 2) / p->pitch_um : 0;
}

static void fit(Panel *p, unsigned width, unsigned height)
{
    p->source_w = width;
    p->source_h = height;
    const bool sideways = p->rotation == 90 || p->rotation == 270;
    unsigned rw = sideways ? height : width, rh = sideways ? width : height;
    p->fit_w = p->width;
    p->fit_h = p->height;
    if (p->width * rh <= p->height * rw)
        p->fit_h = (p->width * rh + rw / 2) / rw;
    else
        p->fit_w = (p->height * rw + rh / 2) / rh;
    if (!p->fit_w) p->fit_w = 1;
    if (!p->fit_h) p->fit_h = 1;
    p->left = (p->width - p->fit_w) / 2;
    p->top = (p->height - p->fit_h) / 2;
}

uint32_t panel_point(const Panel *p, unsigned x, unsigned y)
{
    if (!p || x - p->left >= p->fit_w || y - p->top >= p->fit_h) return UINT32_MAX;
    const bool sideways = p->rotation == 90 || p->rotation == 270;
    unsigned u = (2 * (x - p->left) + 1) * (sideways ? p->source_h : p->source_w) / (2 * p->fit_w);
    unsigned v = (2 * (y - p->top) + 1) * (sideways ? p->source_w : p->source_h) / (2 * p->fit_h);
    switch (p->rotation) {
    case 90:  x = v; y = p->source_h - 1 - u; break;
    case 180: x = p->source_w - 1 - u; y = p->source_h - 1 - v; break;
    case 270: x = p->source_w - 1 - v; y = u; break;
    default:  x = u; y = v;
    }
    return (uint32_t)y << 16 | x;
}

static unsigned sample(const Panel *p, const uint8_t *src, unsigned stride, unsigned x, unsigned y)
{
    uint32_t point = panel_point(p, x, y);
    if (point == UINT32_MAX) return p->paper;
    x = point & 65535;
    y = point >> 16;
    return src[y * stride + x / 8] & (128u >> (x % 8)) ? p->ink : p->paper;
}

static void changed(Panel *p, unsigned x, unsigned y)
{
    if (!p->w) {
        p->x = x;
        p->y = y;
        p->w = p->h = 1;
        return;
    }
    if (x < p->x) {
        p->w += p->x - x;
        p->x = x;
    }
    if (x >= p->x + p->w) p->w = x - p->x + 1;
    // Scanlines arrive top to bottom.
    p->h = y - p->y + 1;
}

PanelUpdate panel_present(Panel *p, const uint8_t *source, size_t length,
                          unsigned width, unsigned height, bool force)
{
    if (!p || !source || !p->buffer ||
        !width || width > MAX_EDGE || !height || height > MAX_EDGE ||
        !p->width || p->width > MAX_EDGE || !p->height || p->height > MAX_EDGE ||
        !p->pitch_um || p->pitch_um > 65535 || p->rotation > 270 || p->rotation % 90 ||
        (p->bits != 1 && p->bits != 2 && p->bits != 4 && p->bits != 8 && p->bits != 16) ||
        p->ink >= (1u << p->bits) || p->paper >= (1u << p->bits)) return PANEL_ERROR;
    const unsigned stride = (width + 7) / 8, row = (p->width * p->bits + 7) / 8;
    const size_t input = stride * height, output = row * p->height;
    const uintptr_t src = (uintptr_t)source, dst = (uintptr_t)p->buffer;
    if (length < input || p->capacity < output ||
        (src <= dst ? dst - src < input : src - dst < output)) return PANEL_ERROR;

    bool full = force || !p->valid || width != p->source_w || height != p->source_h;
    fit(p, width, height);
    p->x = p->y = p->w = p->h = 0;
    const bool direct = p->bits == 1 && p->rotation == 0 && p->width == width &&
                        p->height == height && p->ink != p->paper;
    const unsigned step = p->bits == 16 ? 1 : 8 / p->bits;
    for (unsigned y = 0; y < p->height; ++y) {
        uint8_t *line = p->buffer + y * row;
        for (unsigned x = 0; x < p->width; x += step) {
            uint8_t *pixel = line + x * p->bits / 8;
            unsigned value = 0;
            if (direct) {
                // Identical panel geometry: compare eight pixels in one pass.
                value = source[y * stride + x / 8] ^ (p->paper ? 255u : 0u);
                if (width - x < 8) value &= 255u << (8 - (width - x));
            } else {
                for (unsigned i = 0; i < step; ++i) {
                    value <<= p->bits;
                    if (x + i < p->width) value |= sample(p, source, stride, x + i, y);
                }
            }
            if (!full) {
                unsigned previous = p->bits == 16 ? (unsigned)pixel[0] << 8 | pixel[1] : pixel[0];
                unsigned delta = previous ^ value;
                if (!delta) continue;
                if (p->partials >= p->budget) full = true;
                else for (unsigned i = 0; i < step; ++i) {
                    if (delta & ((1u << p->bits) - 1)) changed(p, x + step - 1 - i, y);
                    delta >>= p->bits;
                }
            }
            if (p->bits == 16) *pixel++ = (uint8_t)(value >> 8);
            *pixel = (uint8_t)value;
        }
    }

    p->valid = true;
    if (full || (p->w == p->width && p->h == p->height)) {
        p->x = p->y = p->partials = 0;
        p->w = p->width;
        p->h = p->height;
        return PANEL_FULL;
    }
    if (!p->w) return PANEL_SKIP;
    ++p->partials;
    return PANEL_REGION;
}

#ifdef __wasm__
// The JS adapter reserves disjoint regions in linear memory before configuring
// this instance. One instance owns one descriptor and one retained frame.
extern unsigned char __heap_base;
static Panel panel;
static unsigned info[5];

unsigned panel_base(void) { return (unsigned)(uintptr_t)&__heap_base; }

void panel_setup(unsigned width, unsigned height, unsigned bits, unsigned pitch_um,
                 unsigned rotation, unsigned ink, unsigned paper, unsigned budget,
                 uint8_t *buffer, unsigned capacity)
{
    panel.width = width;
    panel.height = height;
    panel.bits = bits;
    panel.pitch_um = pitch_um;
    panel.rotation = rotation;
    panel.ink = ink;
    panel.paper = paper;
    panel.budget = budget;
    panel.buffer = buffer;
    panel.capacity = capacity;
    panel.valid = false;
}

int panel_draw(unsigned length, unsigned width, unsigned height, bool force)
{
    int update = panel_present(&panel, &__heap_base, length, width, height, force);
    info[0] = panel.x;
    info[1] = panel.y;
    info[2] = panel.w;
    info[3] = panel.h;
    info[4] = panel.partials;
    return update;
}
unsigned *panel_info(void) { return info; }
uint32_t panel_tap(unsigned x, unsigned y) { return panel_point(&panel, x, y); }
unsigned panel_density(void) { return panel_ppi(&panel); }
#endif
