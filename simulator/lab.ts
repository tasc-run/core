// SPDX-License-Identifier: MPL-2.0
import { board } from '../firmware/drivers/device.ts';
import type { Cartridge } from './model.ts';

export interface LabState {
  storage: 'ready' | 'full' | 'unavailable';
  timer: boolean;
  latency: number;
  cartridge: 'essential' | 'focus' | 'ejected';
  battery: number | null;
  charging: boolean;
  gnss: 'off' | 'lost' | 'fix';
  online: boolean;
  sensors: boolean;
}

export function defaults(cartridge: Cartridge = 'Essential'): LabState {
  return {
    storage: 'ready', timer: true, latency: 0,
    cartridge: cartridge === 'Focus' ? 'focus' : 'essential',
    battery: null, charging: false, gnss: 'off', online: false, sensors: true,
  };
}

// A connected receiver can lose its fix. A disabled sensor returns no sample.
// Coordinates are a synthetic fixture. Never query the host's location or network.
export function samples(state: LabState) {
  return {
    battery: state.battery === null ? null : { percent: state.battery, charging: state.charging },
    gnss: !state.sensors || state.gnss === 'off' ? null :
      { fix: state.gnss === 'fix' ? { latitude: 0, longitude: 0 } : null },
    network: state.online ? 'online' : 'offline',
  };
}

export function mounted(state: LabState): Cartridge | null {
  return state.cartridge === 'ejected' ? null : state.cartridge === 'focus' ? 'Focus' : 'Essential';
}

export function attachLab(changed: (previous: LabState) => void, cartridge?: Cartridge) {
  const panel = document.getElementById('hardware-lab')!;
  const state = defaults(cartridge);
  const controls: { button: HTMLButtonElement; patch: Partial<LabState> }[] = [];
  function paragraph(content: string) {
    const node = document.createElement('p');
    node.textContent = content;
    panel.append(node);
    return node;
  }
  paragraph('Simulated conditions for this tab. No device sensors or network requests are used.');
  const result = paragraph('');
  result.setAttribute('role', 'status');
  result.className = 'lab-readout';

  function refresh() {
    for (const { button, patch } of controls) {
      const active = (Object.keys(patch) as (keyof LabState)[]).every(key => state[key] === patch[key]);
      button.setAttribute('aria-pressed', String(active));
      button.disabled = !!patch.gnss && !state.sensors;
    }
    const { battery, gnss, network } = samples(state);
    const charge = battery ? battery.percent + '%' + (battery.charging ? ' charging' : ' battery') : 'No battery data';
    const signal = !state.sensors ? 'Sensors blocked' : !gnss ? 'GNSS off' :
      gnss.fix ? 'GNSS fix at 0°, 0°' : 'GNSS signal lost';
    result.textContent = [charge, signal, network, 'storage ' + state.storage,
      state.timer ? 'timer ready' : 'timer disabled',
      ...(cartridge ? [mounted(state) ?? 'slot empty'] : [])].join(' · ');
  }

  function apply(patch: Partial<LabState>) {
    const previous = { ...state };
    Object.assign(state, patch);
    refresh();
    changed(previous);
  }
  function group(label: string, choices: [string, Partial<LabState>][]) {
    const field = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = label;
    const row = document.createElement('div');
    field.append(legend, row);
    for (const [name, patch] of choices) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = name;
      button.dataset.lab = Object.keys(patch)[0];
      button.onclick = () => apply(patch);
      controls.push({ button, patch });
      row.append(button);
    }
    panel.append(field);
  }

  group('Battery', [['Off', { battery: null, charging: false }], ['5%', { battery: 5, charging: false }],
    ['Charging', { battery: 75, charging: true }]]);
  group('Sensor policy', [['Allowed', { sensors: true }], ['Blocked', { sensors: false }]]);
  group('GNSS receiver', [['Off', { gnss: 'off' }], ['Lost signal', { gnss: 'lost' }], ['Fix', { gnss: 'fix' }]]);
  group('Wi-Fi link', [['Offline', { online: false }], ['Online', { online: true }]]);
  group('Storage', [['Ready', { storage: 'ready' }], ['Full', { storage: 'full' }], ['Unavailable', { storage: 'unavailable' }]]);
  group('Timer service', [['Enabled', { timer: true }], ['Disabled', { timer: false }]]);
  group('E-paper delay', [['Instant', { latency: 0 }], ['250 ms', { latency: 250 }], ['800 ms', { latency: 800 }]]);
  if (cartridge) {
    group('Virtual cartridge', [['Essential', { cartridge: 'essential' }], ['Focus', { cartridge: 'focus' }],
      ['Eject', { cartridge: 'ejected' }]]);
    paragraph('Eject returns Home. Reinsert a cartridge to reopen its apps. Drafts stay in this tab.');
  } else {
    const link = document.createElement('a');
    link.href = '../';
    link.textContent = 'Cartridges';
    paragraph('Test virtual insertion and ejection in ').append(link, '.');
  }
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.textContent = 'Reset simulation';
  reset.onclick = () => apply(defaults(cartridge));
  panel.append(reset);
  const { cpu, memory, power } = board;
  paragraph('Reference board · ' + cpu.model + ' · ' + cpu.cores + ' cores at up to ' + cpu.maxMHz +
    ' MHz · ' + memory.flashMiB + ' MiB flash · ' + memory.psramMiB + ' MiB PSRAM · ' +
    power.capacityMah + ' mAh. Actual revision unverified.');
  refresh();
  return Object.assign(state, {
    // The normal cartridge picker owns persistent selection. Lab overrides never replace it.
    insert(name: Cartridge) {
      cartridge = name;
      state.cartridge = defaults(name).cartridge;
      refresh();
    },
  });
}
