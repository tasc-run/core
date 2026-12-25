// SPDX-License-Identifier: MPL-2.0
import { featureMask } from '../../firmware/drivers/device.ts';

export type Fix = { latitude: number; longitude: number };
export type DevicePort = {
  begin(send: boolean): void;
  call(mask: number, enabled: number, service: number, field: number, value: number): number;
  end(ok: boolean): void;
};
const gps = featureMask(['gnss']), lora = featureMask(['lora']);
type Link = { inbox: string; sequence: number; status: number; queued: number; outbox: string; alert: boolean; position?: Fix };

// One isolated radio per network and virtual device. Nothing leaves this tab.
// Deliver and drop are explicit so a test can distinguish queueing from receipt.
export function virtualDevices(current: () => string, now = () => performance.now()) {
  let active = false;
  let sample: Fix | null | undefined;
  let stamp = 0;
  let sending = false, committed = false, network = 0, text = '';
  const mail = new Map<string, Link>();
  function link(service: number, id = current()) {
    const key = id + service;
    let r = mail.get(key);
    if (!r) {
      r = { inbox: '', sequence: 0, status: 0, queued: 0, outbox: '', alert: false };
      mail.set(key, r);
    }
    if (r.status === 1 && (now() - r.queued >= 30000 || (r.alert &&
        (now() - stamp >= 30000 || !sample || sample.latitude !== r.position?.latitude ||
         sample.longitude !== r.position.longitude)))) {
      r.position = undefined;
      r.outbox = '';
      r.status = 4;
    }
    return r;
  }
  function status(enabled: number) {
    if (!active || sample === undefined) return 0;
    if (!(enabled & gps)) return 4;
    if (sample === null) return 1;
    return now() - stamp >= 30000 ? 3 : 2;
  }
  function reset() {
    sending = committed = false;
    text = '';
    network = 0;
  }
  return {
    get active() { return active; },
    setActive(on: boolean) {
      active = on;
      reset();
      if (!on) { mail.clear(); sample = undefined; }
    },
    sample(position?: Fix | null, expired = false) {
      sample = position && (Math.abs(position.latitude) > 90 || Math.abs(position.longitude) > 180 ||
        !Number.isFinite(position.latitude + position.longitude)) ? null : position;
      stamp = now() - (expired ? 30000 : 0);
      for (const service of [2,3]) link(service);
    },
    status,
    pending(service: number) { return active && link(service).status === 1; },
    finish(service: number, target?: string) {
      if (!active || target === current() || (service !== 2 && service !== 3)) return false;
      const r = link(service);
      if (r.status !== 1) return false;
      if (target) {
        const peer = link(service, target);
        peer.inbox = r.outbox;
        peer.sequence++;
      }
      r.status = target ? 3 : 4;
      r.position = undefined;
      r.outbox = '';
      return true;
    },
    begin(send: boolean) { reset(); sending = send; },
    call(mask: number, enabled: number, service: number, field: number, value: number) {
      if (service === 1) {
        const state = mask & gps ? status(enabled) : 4;
        if (field === 0) return state;
        if (field === 3) return state && state !== 4 ? 1 : 0;
        if (!sample || state !== 2 || (field !== 1 && field !== 2)) return -2147483648;
        return Math.round((field === 1 ? sample.latitude : sample.longitude) * 1e6);
      }
      if (service !== 2 && service !== 3) return 0;
      if (!(mask & lora)) return field ? 0 : 4;
      if (!active) return 0;
      if (!(enabled & lora)) return field ? 0 : 4;
      const r = link(service);
      if (field === 0) return 1;
      if (field >= 1 && field <= 16 && [0,16,32].includes(value))
        return r.inbox.charCodeAt(value + field - 1) || 0;
      if (field === 17) return r.sequence;
      if (field === 18) return r.status;
      if (field === 19) return r.alert ? r.status : 0;
      if (!sending || committed || (network && service !== network)) return 0;
      if (field === 32 && value >= 32 && value <= 126 && text.length < 48) {
        network = service;
        text += String.fromCharCode(value);
        return 1;
      }
      if (field !== 33 || !text || text.length !== value || r.status === 1) return -1;
      if (text.startsWith('TEST SOS ') && (!(mask & gps) || status(enabled) !== 2)) return 0;
      committed = true;
      return 1;
    },
    end(ok: boolean) {
      if (ok && committed) {
        const alert = text.startsWith('TEST SOS ');
        Object.assign(link(network), { outbox: text, status: 1, queued: now(), alert, position: alert && sample ? {...sample} : undefined });
      }
      reset();
    },
  };
}
