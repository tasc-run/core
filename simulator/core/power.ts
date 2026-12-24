// SPDX-License-Identifier: MPL-2.0
// Bits 0 and 1 are durable preferences. Charging and sleep are observations.
// Effective policy bits 4 and 5 come exclusively from the selected Core.
export const power = { saver: 1, blockSensors: 2, asleep: 4, charging: 8, saving: 16, sensorsOff: 32, error: 64 };
export const unknownBattery = 0xffffffff;
const key = 'tasc.core.power.v1';
type Store = Pick<Storage, 'getItem' | 'setItem'>;

export function powerSettings(store?: Store) {
  let preferences = 0;
  let error = false;
  try {
    const raw = store?.getItem(key);
    if (raw != null) {
      if (!/^[0-3]$/.test(raw)) throw Error('Invalid power preferences');
      preferences = Number(raw);
    }
  } catch {
    // Match firmware: after an unreadable record, do not enable sensors by default.
    preferences = power.blockSensors;
    error = true;
  }
  return {
    toggle(action: 13 | 14, available: boolean) {
      preferences ^= action === 13 ? power.saver : power.blockSensors;
      try {
        if (!available || !store) throw Error('Storage unavailable');
        store.setItem(key, String(preferences));
        error = store.getItem(key) !== String(preferences);
      } catch { error = true; }
    },
    current(core: { power(flags: number, battery: number): number }, asleep: boolean,
            lab: { battery: number | null; charging: boolean }) {
      const flags = preferences | (asleep ? power.asleep : 0) | (lab.charging ? power.charging : 0);
      return core.power(flags, lab.battery ?? unknownBattery) | (error ? power.error : 0);
    },
  };
}
