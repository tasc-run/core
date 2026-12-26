// SPDX-License-Identifier: MPL-2.0
// Local virtual radio. No network, Bluetooth, GNSS, persistent keys or user input.
import { createFindOwner, sealWitness, type Fix } from './find-link.ts';
import { createFindGateway } from './find-gateway.ts';

export const nodes = ['A', 'B', 'C', 'D', 'E', 'R1', 'R2', 'G'] as const;
export type FindNode = typeof nodes[number];
export type Route = (node: FindNode, flags: number, age: number, hops: number) => number | Promise<number>;
export type Path = 'mesh' | 'online' | 'offline' | 'gap';
export type Source = 'gps' | 'witness' | 'none';
type Report = { kind: 'device' | 'witness'; fix: Fix; at: number };
const role = { origin: 4, witness: 8, relay: 16, gateway: 32, owner: 64 };
const consent = 1, fresh = 128, online = 256, duplicate = 512, full = 1024, session = 2048;
const deviceFix = { latE5: 4512345, lonE5: 1054321, accuracyM: 12 };
const receiverFix = { latE5: 4510000, lonE5: 1050000, accuracyM: 100 };

export function createFindNetwork(route: Route) {
  const gateway = createFindGateway();
  const link = createFindOwner();
  const other = createFindOwner();
  let time = 0, delivered = 0, expired = 0, sent = 0, rx = 0, tx = 0;
  let active = true, busy = false;
  const relays = { R1: false, R2: false };
  let result = 'Ready', report: Report | null = null;
  let path: FindNode[] = [];
  let trace: string[] = [];
  // Compare scenarios under identical assumptions. These are illustrative
  // airtime and power inputs, not an SX1262 link budget or battery estimate.
  function transmit(node: FindNode, bytes: number, listeners: number) {
    const ms = (bytes + 12) * 8; // 1 kbit/s effective, 12 virtual framing bytes
    tx += ms;
    rx += ms * listeners;
    sent++;
    path.push(node);
  }
  function view() {
    return { time, delivered, expired, relays: { ...relays }, pending: gateway.size(), sent,
      energyMJ: Math.round(3.3 * (35 * tx + 6 * rx) / 100) / 10,
      result, path: [...path], trace: [...trace],
      report: report && { ...report, fix: { ...report.fix } } };
  }
  async function decision(node: FindNode, flags: number, hops = 0, age = 0) {
    if (!active) throw Error('Find stopped');
    // C declines participation. D has an unrelated Link session.
    const off = node === 'C' || (node === 'R1' || node === 'R2') && !relays[node];
    const options = flags | (off ? 0 : consent) | (node === 'D' ? 0 : session);
    const value = await route(node, options, age, hops);
    if (!active) throw Error('Find stopped');
    return value;
  }
  async function accept(packet: string, at: number, hops: number) {
    if (await decision('D', role.owner, hops, time - at) !== 0 ||
        await (await other).open(packet, time)) throw Error('Unexpected non-owner access');
    if (await decision('E', role.owner, hops, time - at) !== 7) return false;
    const opened = await (await link).open(packet, time);
    if (!opened || !active) return false;
    if (await (await link).open(packet, time)) throw Error('Replay accepted');
    if (!active) throw Error('Find stopped');
    if (!report || report.at <= opened.at) report = opened;
    path.push('E');
    delivered++;
    result = opened.kind === 'device' ? 'Device fix received' : 'Witness report received';
    trace.push('D could not open the report. Link accepted it once on E.');
    return true;
  }
  async function run(source: Source, mode: Path) {
    if (!['gps', 'witness', 'none'].includes(source) || !['mesh', 'online', 'offline', 'gap'].includes(mode))
      throw Error('Unknown scenario');
    const origin = await decision('A', role.origin | (source === 'gps' ? fresh : 0));
    if (origin !== (source === 'gps' ? 1 : 2)) { result = 'Discovery unavailable'; return; }
    const { id, publicKey, seal } = await (await link).issue(time);
    const witness = origin === 2;
    if (await decision('C', role.witness | fresh) !== 0) throw Error('Consent ignored');
    trace.push('C opted out. No position from C.');
    let packet: string;
    if (witness) {
      // Only B directly hears A. C is in range but declined. D only hears
      // relays and must never report their location as that of A.
      transmit('A', 16 + 65, 1);
      const reply = await decision('B', role.witness | (source === 'witness' ? fresh : 0));
      if (reply !== 3) { result = 'No direct witness with a fix'; return; }
      packet = await sealWitness({ id, publicKey }, receiverFix, time);
      trace.push('B heard A directly and encrypted its own location.');
    } else {
      packet = await seal(deviceFix);
      trace.push('A encrypted a fresh sample fix for Link.');
    }
    const bytes = packet.length / 2;
    let sender: FindNode = witness ? 'B' : 'A';
    for (const [hop, repeater] of (['R1', 'R2'] as const).entries()) {
      const connected = mode !== 'gap' || hop === 0;
      transmit(sender, bytes, connected ? 1 : 0);
      if (!connected) { result = 'R2 out of range'; return; }
      if (await decision(repeater, role.relay, hop) !== 4) { result = repeater + ' disabled'; return; }
      sender = repeater;
    }
    if (await decision('R1', role.relay | duplicate, 1) !== 0 ||
        await decision('R2', role.relay, 2) !== 0) throw Error('Relay loop');
    transmit(sender, bytes, 2);
    trace.push('Two relays forwarded ' + bytes + ' encrypted bytes each. Duplicate dropped.');
    if (mode === 'mesh') {
      if (!await accept(packet, time, 2)) result = 'Owner unavailable';
      return;
    }
    path.push('G');
    const flags = role.gateway | (mode === 'online' ? online : 0) | (gateway.full() ? full : 0);
    const action = await decision('G', flags, 2);
    if (action === 6) {
      if (!await accept(packet, time, 2)) result = 'Owner unavailable';
    } else if (action === 5 && gateway.enqueue(packet, time, time)) {
      result = 'Queued at gateway';
      trace.push('Backhaul offline. The gateway holds ciphertext only.');
    } else result = gateway.full() ? 'Gateway full' : 'Gateway unavailable';
  }
  async function reconnect() {
    result = 'Nothing queued';
    if (gateway.size()) path.push('G');
    for (const item of gateway.pending(time)) {
      if (await decision('G', role.gateway | online, 2, time - item.at) !== 6 ||
          !await accept(item.packet, item.at, 2)) {
        result = 'Delivery pending';
        break;
      }
      gateway.ack(item.packet.slice(0, 32));
    }
  }
  async function perform(task: () => Promise<void>) {
    if (!active || busy) throw Error('Find session unavailable');
    busy = true;
    trace = [];
    path = [];
    try {
      await task();
      if (!active) throw Error('Find stopped');
      return view();
    } finally { busy = false; }
  }
  return {
    view,
    setRelay(node: 'R1' | 'R2', on: boolean) {
      if (!active || busy || !['R1', 'R2'].includes(node) || typeof on !== 'boolean') throw Error('Invalid relay');
      relays[node] = on;
      path = [];
      trace = [];
      result = node + (on ? ' enabled' : ' disabled');
      return view();
    },
    run: (source: Source, mode: Path) => perform(() => run(source, mode)),
    reconnect: () => perform(reconnect),
    advance(seconds: number) {
      if (!active || busy || !Number.isSafeInteger(seconds) || seconds < 1 || time + seconds > 0xffffffff)
        throw Error('Invalid virtual time');
      time += seconds;
      const removed = gateway.expire(time);
      expired += removed;
      if (report && time - report.at >= 900) report = null;
      result = removed ? 'Expired at gateway' : 'Clock advanced';
      path = [];
      trace = [];
      return view();
    },
    stop() {
      active = false;
      gateway.reset();
      void link.then(owner => owner.reset());
      void other.then(owner => owner.reset());
      report = null;
      trace = [];
      path = [];
      result = 'Off';
    },
  };
}
export type FindNetwork = ReturnType<typeof createFindNetwork>;
