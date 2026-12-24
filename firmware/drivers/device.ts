// SPDX-License-Identifier: MPL-2.0
// Stable bit positions in a .tasc header and in the guest feature query. Append only.
export const features = ['display', 'keyboard', 'touch', 'storage', 'clock', 'timer',
  'wifi', 'bluetooth', 'gnss', 'lora', 'imu', 'battery'] as const;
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
  display: { width: number; height: number; bits: number; diagonal: number; pitch: number };
  supported: readonly Feature[];
}

// Family profile. Never infer the optional modem, audio or light sensor from the name.
export const board = {
  version: 1, id: 'lilygo-t-deck-pro', model: 'LILYGO T-Deck Pro', revision: null,
  display: { width: 240, height: 320, bits: 1, diagonal: 3.1, pitch: 0.196 },
  supported: ['display', 'keyboard', 'touch', 'storage', 'clock', 'timer',
    'wifi', 'bluetooth', 'gnss', 'lora', 'imu', 'battery'],
} as const satisfies BoardProfile;

// These adapters expose virtual input and a framebuffer. No radio or sensor driver is active.
export const adapters = {
  core: ['display', 'keyboard', 'touch', 'storage'],
  cartridges: ['display', 'keyboard', 'touch', 'storage', 'clock', 'timer'],
  qemu: ['display', 'keyboard', 'touch', 'storage'],
} as const satisfies Record<string, readonly Feature[]>;
