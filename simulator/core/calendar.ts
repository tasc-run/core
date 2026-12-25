// SPDX-License-Identifier: MPL-2.0
import { editStamp, type openClock } from './clock.ts';
import type { startCore } from '../wasm/driver.ts';

type Services = Pick<Awaited<ReturnType<typeof startCore>>, 'minute' | 'agenda'>;
type Appointment = { stamp: string; title: string; lead: number; ack: boolean };
type StoragePort = Pick<Storage, 'getItem' | 'setItem'>;
const key = 'tasc.core.calendar.v1';
const validate = 0, save = 1, remove = 2, acknowledge = 3, next = 4, previous = 5, due = 6;
const leads = [0, 10, 60, 255];
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function unpack(records: Uint8Array, slot: number): Appointment {
  const offset = (slot - 1) * 32;
  const title = records.subarray(offset + 16, offset + 30);
  return {
    stamp: decoder.decode(records.subarray(offset, offset + 16)),
    title: decoder.decode(title).replace(/\0+$/, ''),
    lead: records[offset + 30],
    ack: !!records[offset + 31],
  };
}

function pack(item: Appointment) {
  const record = new Uint8Array(32);
  record.set(encoder.encode(item.stamp));
  record.set(encoder.encode(item.title), 16);
  record[30] = item.lead;
  return record;
}

const blank = (): Appointment => ({ stamp: '', title: '', lead: 0, ack: false });

// Drafts stay in the display driver. Core owns dates, ordering, mutations and due selection.
export function openCalendar(core: Services, storage: StoragePort | undefined, clock: Pick<ReturnType<typeof openClock>, 'local' | 'utc'>) {
  let records = new Uint8Array(512);
  let snapshot: string | null = null;
  let ready = false;
  try {
    if (storage) {
      snapshot = storage.getItem(key);
      if (snapshot !== null) {
        if (snapshot.length !== 684) throw Error('Invalid calendar length');
        const binary = atob(snapshot);
        if (binary.length !== records.length || btoa(binary) !== snapshot) throw Error('Invalid calendar data');
        records.set(Uint8Array.from(binary, c => c.charCodeAt(0)));
      }
      ready = core.agenda(validate, records) === 0;
    }
  } catch { /* Corrupt or unreadable data must not be overwritten. */ }

  let slot = 0, mode = 0, error = '';
  let draft = blank(), creating = false, replace = true, openedStamp = '';
  function alarm(now: string) {
    return ready ? core.agenda(due, records, 0, undefined, core.minute(now)) : 0;
  }
  function appointment(index: number) {
    const item = unpack(records, index);
    return { ...item, stamp: clock.local(item.stamp) };
  }
  function select(index: number) {
    slot = index;
    mode = 0;
    error = '';
  }
  function commit(op: number, target: number, writable: boolean, entry?: Uint8Array) {
    const changed = records.slice();
    const result = core.agenda(op, changed, target, entry);
    if (result > 16 || !result) {
      error = ({ 17: 'Invalid date', 18: 'Title required', 19: 'Calendar full' } as Record<number, string>)[result] ?? 'Storage error';
      return;
    }
    try {
      if (!writable || !storage || storage.getItem(key) !== snapshot) throw Error('Storage unavailable or stale');
      const value = btoa(String.fromCharCode(...changed));
      storage.setItem(key, value);
      if (storage.getItem(key) !== value) throw Error('Readback failed');
      snapshot = value;
      records = changed;
      select(op === remove ? core.agenda(next, records) : result);
    } catch { error = 'Storage error'; }
  }
  function type(text: string, backspace: boolean) {
    if (mode === 1) {
      const title = backspace ? draft.title.slice(0, -1) : (replace ? '' : draft.title) + text;
      if (title.length > 14 || /[^ -~]/.test(title)) { error = '14 ASCII max'; return; }
      draft.title = title;
    } else {
      const date = mode === 2;
      const stamp = editStamp(draft.stamp, date, text, replace, backspace);
      if (stamp === undefined) {
        error = date ? 'Invalid date' : 'Invalid time';
        return;
      }
      draft.stamp = stamp;
    }
    replace = false;
  }
  function action(command: string, now: string, writable: boolean, text = '') {
    if (!ready) return;
    error = '';
    if (!mode) {
      if (command === 'cal-prev' || command === 'cal-next') select(core.agenda(command === 'cal-next' ? next : previous, records, slot));
      if (command === 'cal-new' || (command === 'cal-edit' && slot)) {
        creating = command === 'cal-new';
        draft = creating ? { ...blank(), stamp: clock.local(now) || '           ' } : appointment(slot);
        openedStamp = draft.stamp;
        mode = 1;
        replace = true;
      }
      if (command === 'cal-del' && slot) mode = 5;
      if (command === 'cal-ack' && slot && slot === alarm(now)) commit(acknowledge, slot, writable);
      return;
    }
    if (command === 'cal-cancel') return select(slot);
    if (command === 'cal-prev') {
      mode = mode === 5 ? 0 : mode - 1;
      replace = true;
      return;
    }
    if ((command === 'cal-type' || command === 'cal-bk') && mode <= 3) return type(text, command === 'cal-bk');
    if ((command === 'cal-inc' || command === 'cal-dec') && mode === 4) {
      draft.lead = leads[(leads.indexOf(draft.lead) + (command === 'cal-inc' ? 1 : 3)) % leads.length];
    }
    if (command !== 'cal-ok') return;
    if (mode === 5) return commit(remove, slot, writable);
    if (mode === 4) {
      // Editing only the title must not reinterpret a wall time after a GPS change.
      const stamp = !creating && draft.stamp === openedStamp ? unpack(records, slot).stamp : clock.utc(draft.stamp);
      if (!stamp) { error = 'Invalid time'; return; }
      return commit(save, creating ? 0 : slot, writable, pack({ ...draft, stamp }));
    }
    if (mode === 1 && !draft.title.trim()) { error = 'Title required'; return; }
    if (mode === 2 && !core.minute(draft.stamp.slice(0, 10) + ' 00:00')) { error = 'Invalid date'; return; }
    if (mode === 3 && !core.minute(draft.stamp)) { error = 'Invalid time'; return; }
    mode++;
    replace = true;
  }
  return {
    get mode() { return mode; },
    enter(now: string) { select(ready ? alarm(now) || core.agenda(next, records) : 0); },
    action,
    view(now: string) {
      const pending = alarm(now);
      const item = mode > 0 && mode < 5 ? draft : slot ? appointment(slot) : blank();
      let count = 0;
      for (let i = 0; i < records.length; i += 32) if (records[i]) count++;
      const hint = !ready ? 'Storage error' : error || (mode ? '' : count + ' saved');
      const canAck = (!mode || mode === 5) && !!pending && slot === pending;
      const flags = item.lead | (item.ack && (!mode || mode === 5) ? 256 : 0) | (canAck ? 512 : 0);
      return { now: clock.local(now), mode, title: item.title, stamp: item.stamp, lead: flags, hint, canAck, slot,
        reminder: pending ? appointment(pending) : undefined };
    },
  };
}

export type CalendarView = ReturnType<ReturnType<typeof openCalendar>['view']>;
