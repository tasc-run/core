// SPDX-License-Identifier: MPL-2.0
import type { startCore } from '../wasm/driver.ts';
import type { openClock } from './clock.ts';
import type { Cartridge } from './cartridge.ts';

type Core = Awaited<ReturnType<typeof startCore>>;
type Port = Pick<Storage, 'getItem' | 'setItem'>;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const ids = ['calendar', 'clock', 'tasks'] as const;
const pins = [
  '4e46c296a69464e64d9a360086ac76f0f5b33b348e139048f5c4d874400b2dd6',
  '84a8d1ac77728a18c79fa6939db048923c522610903708b4bc0730140c0b40e0',
  '9c5a8cc4c7173e0e6d8639562728484fcc0637f64255a1936fc3987e25d4b211',
];
const worlds = [[41902800,12496400], [51507400,-127800], [35676200,139650300], [40712800,-74006000], [-33868800,151209300]];
const names = ['organizer', 'calendar', 'alarms', 'tasks', 'notifications', 'preferences'];
const actions = ['', '', 'org-left', 'open', 'org-right', 'up', 'down', 'back', 'cal-type', 'cal-bk', 'right', 'left'];
const storeKey = 'tasc.core.organizer.v1';
export type Binaries = { service: ArrayBuffer; apps: ArrayBuffer[] };

async function get(url: URL) {
  const response = await fetch(url);
  if (!response.ok) throw Error('Package unavailable');
  return response.arrayBuffer();
}

export function downloadApps() {
  return Promise.all([
    get(new URL('../calendar.tasc', import.meta.url)).catch(() => new ArrayBuffer(0)),
    get(new URL('../clock.tasc', import.meta.url)).catch(() => new ArrayBuffer(0)),
    get(new URL('../tasks.tasc', import.meta.url)).catch(() => new ArrayBuffer(0)),
  ]);
}

// Only reviewed releases run on the browser main thread. The local QEMU
// monitor also accepts owner-supplied packages under the interpreter budget.
async function release(bytes: ArrayBuffer, index: number) {
  if (bytes.byteLength < 96 || bytes.byteLength > 65624) throw Error('Invalid package size');
  const body = bytes.slice(0, -32);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
  const trailer = new Uint8Array(bytes, body.byteLength);
  if (digest.some((v,i) => trailer[i] !== v) ||
      Array.from(digest, v => v.toString(16).padStart(2, '0')).join('') !== pins[index])
    throw Error('Unrecognized service release');
  const module = await WebAssembly.compile(body.slice(56));
  return { digest, start() {
    const exports = new WebAssembly.Instance(module).exports as unknown as {
      memory: WebAssembly.Memory; tasc_services(): number;
      tasc_service_kind(): number; tasc_step_service(action: number): number;
    };
    if (exports.tasc_service_kind() !== index + 1) throw Error('Invalid service category');
    const mailbox = new Uint8Array(exports.memory.buffer, exports.tasc_services(), 4096);
    return (action: number, view: Uint8Array) => {
      mailbox.set(view);
      try {
        const op = exports.tasc_step_service(action);
        view.set(mailbox.subarray(3200), 3200);
        return op;
      } finally { mailbox.fill(0); }
    };
  }};
}

type Service = {
  memory: WebAssembly.Memory; org_reset(ready: number): number; org_read_only(): void;
  org_records(): number; org_preferences(): number; org_mail(): number; org_text(): number;
  org_time(utc: number, seconds: number): number; org_open(target: number): void;
  org_action(action: number): number; org_page(): number; org_mode(): number;
  org_due(): number; org_title(): number; org_stamp(): number; org_count(): number;
  org_wake(): number; org_language(): number;
};
function decode(s: string, n: number) {
  if (s.length !== Math.ceil(n / 3) * 4) throw Error('Invalid storage length');
  const raw = atob(s);
  if (raw.length !== n || btoa(raw) !== s) throw Error('Invalid storage');
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
function migrate(core: Core, storage: Port, records: Uint8Array, prefs: Uint8Array) {
  const prior = storage.getItem('tasc.core.calendar.v1');
  if (prior === null) return;
  const old = decode(prior, 512);
  if (core.agenda(0, old)) throw Error('Invalid legacy agenda');
  const data = new DataView(records.buffer, records.byteOffset, records.byteLength);
  for (let i = 0; i < 16; ++i) {
    const record = old.slice(i*32, (i+1)*32);
    if (!record[0]) continue;
    data.setUint32(i*96, core.minute(decoder.decode(record.slice(0,16))), true);
    records.set([1, record[30], record[31], 0, ...record.slice(16, 30)], i*96+4);
    prefs[8] = 4; // Existing system reminders survive before the first app grant.
  }
}
export async function organizer(core: Core, storage: Port | undefined, clock: ReturnType<typeof openClock>,
  writable: () => boolean, supplied?: Binaries, cartridge?: Cartridge) {
  const onCard = cartridge?.apps;
  const [serviceBytes, apps] = await Promise.all([
    supplied?.service ?? get(new URL('../wasm/organizer.wasm', import.meta.url)),
    onCard ?? supplied?.apps ?? downloadApps(),
  ]);
  const packages = await Promise.allSettled(apps.map(release));
  if (onCard && packages.some(entry => entry.status === 'rejected')) throw Error('Unrecognized cartridge package.');
  const portable = cartridge?.options.organizer ? cartridge : undefined;
  const session = onCard || portable ? cartridge : undefined;
  let localRecords: Uint8Array | undefined;
  let localGrants: Uint8Array | undefined;
  type Package = Awaited<ReturnType<typeof release>>;
  let guest: ReturnType<Package['start']> | undefined;
  let active = 0, snapshot: string | null = null, removed = 0;
  let service: Service;
  const bytes = (at: number, length: number) => new Uint8Array(service.memory.buffer, at, length);
  function persist(preferences = 1) {
    try {
      if (!writable() || !storage || storage.getItem(storeKey) !== snapshot) return 0;
      session?.check();
      if (portable && !preferences) {
        portable.saveRecords(records);
        return 1;
      }
      // The local package mask and preferences never travel with the agenda.
      // Cartridge permissions last for one insertion, including Core restarts.
      const encoded = btoa(String.fromCharCode(...(localRecords ?? records), ...prefs.subarray(0, 8),
        ...(localGrants ?? prefs.subarray(8)), removed));
      storage.setItem(storeKey, encoded);
      if (storage.getItem(storeKey) !== encoded) return 0;
      snapshot = encoded;
      session?.grants.set(prefs.subarray(8));
      return 1;
    } catch { return 0; }
  }
  const { instance } = await WebAssembly.instantiate(serviceBytes, { env: {
    org_offset(utc: number) { return clock.offset(utc); },
    org_world(i: number, utc: number) {
      const offset = core.zone(worlds[i][0], worlds[i][1], utc);
      return offset === 1440 ? 0 : offset;
    },
    org_commit: persist,
    org_launch(kind: number, pin: number) {
      if (kind < 1 || kind > 3 || (!onCard && (removed & (1 << (kind-1))))) return 0;
      try { session?.check(); } catch { return 0; }
      const entry = packages[kind - 1];
      if (entry?.status !== 'fulfilled') return 0;
      const pkg = entry.value;
      guest = pkg.start();
      active = kind;
      bytes(pin, 32).set(pkg.digest);
      return kind;
    },
    org_dispatch(action: number, ptr: number) {
      try { return guest?.(action, bytes(ptr,4096)) ?? -1; } catch { return -1; }
    },
  } });
  service = instance.exports as unknown as Service;
  const records = bytes(service.org_records(), 3072), prefs = bytes(service.org_preferences(), 112);
  let ready = false;
  try {
    if (storage) {
      snapshot = storage.getItem(storeKey);
      if (snapshot === null) migrate(core, storage, records, prefs);
      else {
        const loaded = decode(snapshot, 3185);
        removed = loaded[3184];
        if (removed > 7) throw Error('Invalid package state');
        records.set(loaded.subarray(0,3072));
        prefs.set(loaded.subarray(3072,3184));
      }
      ready = true;
    }
  } catch { /* Never overwrite a corrupt or unavailable store. */ }
  ready = !!service.org_reset(+ready);
  if (session) {
    if (!ready) throw Error('Device agenda unavailable.');
    localGrants = prefs.slice(8);
    prefs.set(session.grants, 8);
    if (portable) {
      localRecords = records.slice();
      records.set(portable.records);
    }
    if (!service.org_reset(1)) throw Error('Invalid portable agenda.');
    if (portable?.options.readOnly) service.org_read_only();
  }
  function tick(stamp: string, seconds = Math.floor(performance.now()/1000)) {
    service.org_time(core.minute(stamp), seconds);
  }
  function action(command: string, text = '') {
    const index = actions.indexOf(command);
    if (index < 2) throw Error('Unexpected organizer action');
    if (index === 8) {
      const data = encoder.encode(text);
      if (!text.isWellFormed() || data.length > 79 || /[\x00-\x1f\x7f-\x9f]/.test(text)) return false;
      bytes(service.org_text(), 80).fill(0).set(data);
    }
    return !!service.org_action(index);
  }
  return {
    tick, action,
    get mode() { return service.org_mode(); },
    get active() { return service.org_page() === 1 ? ids[active-1] : undefined; },
    get wake() { return !!service.org_wake(); },
    get count() { return service.org_count(); },
    get page() { return service.org_page(); },
    get due() { return service.org_due(); },
    installed(id: string) { return !(removed & (1 << ids.indexOf(id as typeof ids[number]))); },
    toggle(id: string) {
      const i = ids.findIndex(name => name === id);
      if (i < 0 || !ready) return false;
      removed ^= 1 << i;
      if (!persist()) { removed ^= 1 << i; return false; }
      guest = undefined;
      active = 0;
      service.org_open(0);
      return true;
    },
    enter(name: string) {
      service.org_open(Math.max(0, names.indexOf(name)));
    },
    refresh() {
      if ([1, 3].includes(service.org_page())) service.org_action(0);
    },
    view() {
      const lines = bytes(service.org_mail()+3328,768).slice();
      const label = (n: number) => decoder.decode(lines.slice(64*n,64*n+64)).split('\0')[0];
      return {
        lines, page: service.org_page(), mode: service.org_mode(), it: !!service.org_language(),
        labels: Array.from({length:12}, (_,i) => label(i)),
        reminder: service.org_due() ? {
          title: decoder.decode(bytes(service.org_title(),80)).split('\0')[0],
          stamp: core.stamp(service.org_stamp()),
        } : undefined,
      };
    },
  };
}
export type OrganizerView = ReturnType<Awaited<ReturnType<typeof organizer>>['view']>;
