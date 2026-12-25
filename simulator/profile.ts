// SPDX-License-Identifier: MPL-2.0
import { adapters, board, featureMask, namesFor, resolveDevice, type Feature, type Resolver } from '../firmware/drivers/device.ts';
import type { App } from './model.ts';
import { power } from './core/power.ts';
import type { LabState } from './lab.ts';

type Needs = { requires: readonly Feature[]; optional: readonly Feature[] };

// Browsers can expose localStorage while blocking reads or writes. Test a
// separate key so probing never changes a note or an existing preference.
export function storageReady(storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) {
  const key = 'tasc.probe.' + Date.now();
  try {
    if (!storage || storage.getItem(key) !== null) return false;
    storage.setItem(key, '1');
    try { return storage.getItem(key) === '1'; }
    finally { storage.removeItem(key); }
  } catch {
    return false;
  }
}

// The HTML cartridge prototype can keep a draft in memory when storage is denied.
const apps: Record<App, Needs> = {
  Notes: { requires: ['display'], optional: ['keyboard', 'touch', 'storage'] },
  Clock: { requires: ['display', 'clock'], optional: [] },
  Timer: { requires: ['display', 'timer'], optional: ['touch'] },
  Settings: { requires: ['display'], optional: ['storage'] },
  Cartridges: { requires: ['display'], optional: ['storage'] },
};
export const coreNotes: Needs = { requires: ['display', 'storage'], optional: ['keyboard', 'touch'] };
export const coreTimer: Needs = { requires: ['display', 'storage', 'timer'], optional: ['keyboard', 'touch'] };

// Only the HTML prototype runs without a compiled Core.
const prototype: Resolver = {
  enabled: (supported, ready, allowed) => (supported & ready & allowed) >>> 0,
  missing: (enabled, required) => (required & ~enabled) >>> 0,
};

export function capabilities(storage: boolean, core?: Resolver, allowed: readonly Feature[] = board.supported, lab?: LabState, policy = 0, protectedStorage = false, virtualRadio = false) {
  const runtime = core ?? prototype;
  const adapter = core ? adapters.core : adapters.cartridges;
  const writable = storage && (!lab || lab.storage === 'ready');
  const ready: Feature[] = adapter.filter(name => writable || name !== 'storage');
  if (core && protectedStorage && writable && allowed.includes('storage')) ready.push('storage.protected');
  const supported: Feature[] = [...board.supported];
  if (core && virtualRadio) ready.push('lora');
  if (lab) {
    if (lab.controller !== 'none') {
      supported.push(lab.controller);
      ready.push(lab.controller);
      if (allowed === board.supported) allowed = supported;
    }
    if (lab.partial) ready.push('partial-refresh');
    if (lab.battery !== null) ready.push('battery');
    if (lab.online) ready.push('wifi');
    if (lab.gnss !== 'off') ready.push('gnss');
    allowed = allowed.filter(name => (lab.touch || name !== 'touch') && (lab.timer || name !== 'timer') &&
      (lab.sensors || (name !== 'gnss' && name !== 'imu')));
  }
  if (policy & power.sensorsOff) allowed = allowed.filter(name => name !== 'gnss' && name !== 'imu');
  if (policy & power.asleep)
    allowed = allowed.filter(name => !['timer', 'clock', 'wifi', 'bluetooth', 'lora'].includes(name));
  const { enabled, unavailable, notReady, denied } = resolveDevice({ ...board, supported }, ready, allowed, runtime);
  function check(app: Needs) {
    const required = featureMask(app.requires);
    const missing = namesFor(runtime.missing(enabled, required));
    const declared = required | featureMask(app.optional);
    return {
      compatible: missing.length === 0,
      missing,
      has: (name: Feature) => Boolean(enabled & declared & featureMask([name])),
    };
  }
  return {
    enabled: namesFor(enabled), masks: { supported: featureMask(supported), ready: featureMask(ready), enabled },
    unavailable, notReady, denied,
    check,
    app: (name: App) => check(core && name === 'Notes' ? coreNotes :
      core && name === 'Timer' ? coreTimer : apps[name]),
  };
}

export function showFeatures(profile: ReturnType<typeof capabilities>) {
  const labels: Partial<Record<Feature, string>> = {
    'storage.protected': 'encrypted storage', epaper: 'e-paper', 'partial-refresh': 'partial refresh', wifi: 'Wi-Fi', bluetooth: 'Bluetooth', gnss: 'GNSS', lora: 'LoRa', imu: 'IMU', battery: 'battery gauge',
  };
  for (const key of ['enabled', 'unavailable'] as const) {
    const target = document.getElementById(key + '-features')!;
    const text = profile[key].map(name => {
      const label = labels[name] ?? name;
      if (profile.denied.includes(name)) return label + ' (blocked)';
      if (key === 'enabled' && ['gnss', 'wifi', 'lora', 'battery', 'buttons', 'trackball', 'partial-refresh'].includes(name)) return label + ' (simulated)';
      return label;
    }).join(', ') || 'None';
    if (target.textContent !== text) target.textContent = text;
  }
}
