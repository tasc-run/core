// SPDX-License-Identifier: MPL-2.0
// Stable bit positions in a .tasc header and in the guest feature query. Append only.
export const features = ['display', 'keyboard', 'touch', 'storage', 'clock', 'timer',
  'wifi', 'bluetooth', 'gnss', 'lora', 'imu', 'battery',
  'epaper', 'monochrome', 'grayscale', 'color', 'partial-refresh', 'buttons', 'trackball',
  'storage.protected'] as const;
export type Feature = typeof features[number];

export function featureMask(names: readonly Feature[]) {
  return names.reduce((mask, name) => {
    const index = features.indexOf(name);
    if (index < 0) throw Error('Unknown feature: ' + name);
    return (mask | (1 << index)) >>> 0;
  }, 0);
}

export function namesFor(mask: number): Feature[] {
  return features.filter((_, index) => mask & (1 << index));
}

export interface BoardProfile {
  version: 1;
  id: string;
  model: string;
  revision: string | null;
  cpu: { model: string; cores: number; maxMHz: number };
  memory: { flashMiB: number; psramMiB: number; removable: string | null };
  display: {
    model: string; grayLevels: number; partialRefresh: boolean;
    technology: 'e-paper' | 'lcd' | 'oled'; width: number; height: number;
    bits: number; color: boolean; diagonal: number; pitch: number;
    refreshMs: { partial: number | null; full: number | null };
  };
  input: { keyboard: string | null; touch: string | null; buttons: number | null; trackball: boolean | null };
  power: { capacityMah: number | null; charger: string | null; gauge: string | null };
  radios: Partial<Record<'wifi' | 'bluetooth' | 'lora', string>>;
  sensors: Partial<Record<'gnss' | 'imu', string>>;
  supported: readonly Feature[];
}

// Reference specifications from https://wiki.lilygo.cc/products/t-deck-series/t-deck-pro/
// Unknown or revision-dependent values stay null until checked on a physical board.
export const board = {
  version: 1, id: 'lilygo-t-deck-pro', model: 'LILYGO T-Deck Pro', revision: null,
  cpu: { model: 'ESP32-S3', cores: 2, maxMHz: 240 },
  memory: { flashMiB: 16, psramMiB: 8, removable: 'microSD' },
  display: { model: 'GDEQ031T10', grayLevels: 4, partialRefresh: true,
    technology: 'e-paper', width: 240, height: 320, bits: 1, color: false,
    diagonal: 3.1, pitch: 0.196, refreshMs: { partial: null, full: null } },
  input: { keyboard: 'TCA8418', touch: 'CST328', buttons: null, trackball: null },
  power: { capacityMah: 1500, charger: 'BQ25896', gauge: 'BQ27220' },
  radios: { wifi: '2.4 GHz', bluetooth: 'BLE 5.0', lora: 'SX1262' },
  sensors: { gnss: 'MIA-M10Q', imu: 'BHI260AP' },
  supported: ['display', 'keyboard', 'touch', 'storage', 'clock', 'timer',
    'wifi', 'bluetooth', 'gnss', 'lora', 'imu', 'battery',
    'epaper', 'monochrome', 'grayscale', 'partial-refresh', 'storage.protected'],
} as const satisfies BoardProfile;

// These adapters expose virtual input and a framebuffer. No radio or sensor driver is active.
export const adapters = {
  core: ['display', 'keyboard', 'touch', 'storage', 'clock', 'timer', 'epaper', 'monochrome'],
  cartridges: ['display', 'keyboard', 'touch', 'storage', 'clock', 'timer', 'epaper', 'monochrome'],
  qemu: ['display', 'keyboard', 'touch', 'storage', 'timer', 'epaper', 'monochrome'],
} as const satisfies Record<string, readonly Feature[]>;

// The panel specification and the active framebuffer have different limits.
export function describeDisplay({ display, input }: BoardProfile) {
  const panel = display.diagonal + '″ ' + display.technology + ' · ' + display.width + ' × ' + display.height + ' pixels';
  const touch = input.touch ? 'Touch · ' + input.touch : 'No touch';
  const ink = display.color ? 'Color' : 'Black and white';
  const tones = display.grayLevels > 2 ? ' · up to ' + display.grayLevels + ' gray levels' : '';
  const refresh = display.partialRefresh ? 'Full and partial refresh' : 'Full refresh';
  const output = display.bits + '-bit ' + (display.bits === 1 ? 'black and white' : display.color ? 'color' : 'grayscale');
  return { panel, touch, palette: ink + tones, refresh, output };
}

export interface Resolver {
  enabled(supported: number, ready: number, allowed: number): number;
  missing(enabled: number, required: number): number;
}

// The same adapter may be used on multiple boards. Only the Core decides
// which of its services are both supported and permitted for this session.
export function resolveDevice(profile: BoardProfile, ready: readonly Feature[], allowed: readonly Feature[], core: Resolver) {
  const supported = featureMask(profile.supported);
  const active = featureMask(ready);
  const enabled = core.enabled(supported, active, featureMask(allowed));
  return {
    enabled,
    unavailable: namesFor(core.missing(enabled, supported)),
    notReady: namesFor(core.missing(active, supported)),
    denied: namesFor(core.missing(enabled, supported & active)),
  };
}
