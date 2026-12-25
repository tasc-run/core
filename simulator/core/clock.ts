// SPDX-License-Identifier: MPL-2.0
import type { startCore } from '../wasm/driver.ts';

type Services = Pick<Awaited<ReturnType<typeof startCore>>, 'minute' | 'stamp' | 'zone'>;
type Fix = { latitude: number; longitude: number; utcMinute?: number };
type Prefs = { automatic: boolean; offset: number; delta: number };
type StoragePort = Pick<Storage, 'getItem' | 'setItem'>;
const key = 'tasc.core.clock.v1';
const pad = (n: number) => String(n).padStart(2, '0');

function zoneLabel(offset: number) {
  const magnitude = Math.abs(offset);
  return 'UTC' + (offset < 0 ? '-' : '+') + pad(Math.floor(magnitude / 60)) + ':' + pad(magnitude % 60);
}

// Date and time share one edit buffer in both native views. Preserve the
// untouched field in its original position while typing a partial date.
export function editStamp(stamp: string, date: boolean, text: string, replace: boolean, backspace: boolean) {
  const prefix = date ? stamp.slice(0, 10) : stamp.slice(11);
  const old = prefix.replace(/\D/g, '');
  const digits = backspace ? old.slice(0, -1) : (replace ? '' : old) + text.replace(date ? /-/g : /:/g, '');
  if (!/^\d*$/.test(digits) || digits.length > (date ? 8 : 4)) return;
  return date
    ? digits.replace(/^(\d{4})(?=\d)/, '$1-').replace(/^(\d{4}-\d{2})(?=\d)/, '$1-').padEnd(10) + stamp.slice(10)
    : stamp.slice(0, 11) + digits.replace(/^(\d{2})(?=\d)/, '$1:');
}

export function openClock(core: Services, storage: StoragePort | undefined, fix: () => Fix | null,
                          host = () => Math.floor(Date.now() / 60000)) {
  let saved: Prefs = { automatic: true, offset: 0, delta: 0 };
  let snapshot: string | null = null;
  let ready = false;
  try {
    if (storage) {
      snapshot = storage.getItem(key);
      if (snapshot !== null) {
        const value = JSON.parse(snapshot);
        if (typeof value.automatic !== 'boolean' || !Number.isInteger(value.offset) ||
            value.offset % 15 || value.offset < -720 || value.offset > 840 ||
            !Number.isInteger(value.delta) || !core.stamp(host() + value.delta)) throw Error('Invalid clock preferences');
        saved = value;
      }
      ready = true;
    }
  } catch { /* Use host UTC and protect unreadable preferences. */ }

  let edit = { ...saved }, mode = 0, error = '', changed = '', replace = true;
  function gps(prefs: Prefs, utc: number) {
    const position = prefs.automatic ? fix() : null;
    return position && core.zone(Math.round(position.latitude * 1e6), Math.round(position.longitude * 1e6), utc);
  }
  function offset(prefs: Prefs, utc: number) {
    const zone = gps(prefs, utc);
    return zone === null || zone === 1440 ? prefs.offset : zone;
  }
  function instant(prefs: Prefs) {
    if (!prefs.automatic) return host() + prefs.delta;
    const gpsMinute = fix()?.utcMinute;
    return gpsMinute !== undefined && core.stamp(gpsMinute) ? gpsMinute : host();
  }
  function local(stamp: string) {
    const utc = core.minute(stamp);
    return utc ? core.stamp(utc + offset(saved, utc)) : '';
  }
  function utc(stamp: string, original?: string) {
    const wall = core.minute(stamp);
    if (!wall) return '';
    // Resolve the offset at the event, as on the firmware. A repeated hour
    // retains its original instant on edits. A skipped hour cannot round-trip.
    if (original && local(original) === stamp) return original;
    let minute = wall;
    for (let i = 0; i < 3; i++) minute = wall - offset(saved, minute);
    const candidate = core.stamp(minute);
    return local(candidate) === stamp ? candidate : '';
  }
  function view() {
    const now = instant(edit);
    const zone = gps(edit, now);
    const fallback = mode === 1 && zone !== null && zone !== 1440;
    const hint = error || (!ready ? 'Storage error' : !edit.automatic ? 'Manual' : fallback ? 'Fallback zone'
      : zone === null ? 'No GPS - host UTC' : zone === 1440 ? 'GPS zone unknown' : 'GPS synced');
    const minutes = offset(edit, now);
    return { stamp: changed || core.stamp(now + minutes), zone: zoneLabel(fallback ? edit.offset : minutes), hint, mode, automatic: edit.automatic };
  }
  function action(command: string, writable: boolean, text = '') {
    error = '';
    if (command === 'clk-source') {
      edit.automatic = !edit.automatic;
      edit.delta = 0;
      changed = '';
      mode = 0;
    } else if (command === 'clk-plus' || command === 'clk-minus') {
      mode = 1;
      edit.offset += command === 'clk-plus' ? 15 : -15;
      if (edit.offset > 840) edit.offset = -720;
      else if (edit.offset < -720) edit.offset = 840;
    } else if (command === 'clk-date' || command === 'clk-time') {
      if (!edit.automatic) mode = command === 'clk-date' ? 2 : 3;
    } else if (command === 'up' || command === 'down') {
      do { mode = (mode + (command === 'up' ? 4 : 1)) % 5; } while (edit.automatic && (mode === 2 || mode === 3));
    } else if (command === 'clk-type' || command === 'clk-bk') {
      if (edit.automatic || (mode !== 2 && mode !== 3)) return;
      const stamp = editStamp(view().stamp, mode === 2, text, replace, command === 'clk-bk');
      if (stamp === undefined) { error = mode === 2 ? 'Invalid date' : 'Invalid time'; return; }
      changed = stamp;
      replace = false;
      return;
    } else if (command === 'clk-save') {
      if (changed) {
        const minute = core.minute(changed);
        if (!minute || !core.stamp(minute - edit.offset)) {
          error = 'Invalid date/time';
          return;
        }
        edit.delta = minute - edit.offset - host();
      }
      try {
        if (!writable || !ready || !storage || storage.getItem(key) !== snapshot) throw Error('Storage unavailable or stale');
        const value = JSON.stringify(edit);
        storage.setItem(key, value);
        if (storage.getItem(key) !== value) throw Error('Readback failed');
        snapshot = value;
        saved = { ...edit };
        return true;
      } catch { error = 'Storage error'; }
    }
    replace = true;
  }
  return {
    now: () => core.stamp(instant(saved)), offset: (t: number) => offset(saved, t), local, utc, action, view,
    enter() {
      mode = 0;
      edit = { ...saved };
      error = changed = '';
      replace = true;
    },
  };
}

export type ClockView = ReturnType<ReturnType<typeof openClock>['view']>;
