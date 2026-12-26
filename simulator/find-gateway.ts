// SPDX-License-Identifier: Apache-2.0
type Sighting = { packet: string; at: number };
const capacity = 8;
const lifetime = 900;

function validTime(value: number) {
  return Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
}

// Only Link can authenticate the contents. Check the wire shape before
// reserving a slot, including the uncompressed point prefix on witness reports.
function envelope(packet: string) {
  if (typeof packet !== 'string' || (packet.length !== 120 && packet.length !== 250)) return false;
  if (/[^0-9a-f]/.test(packet)) return false;
  return packet.length === 120
    ? packet.startsWith('0101', 32)
    : packet.startsWith('0102', 32) && packet.startsWith('04', 60);
}

export function createFindGateway() {
  const queue = new Map<string, Sighting>();
  let latest = 0;

  function advance(now: number) {
    if (!validTime(now) || now < latest) return;
    latest = now;
    const before = queue.size;
    for (const [id, sighting] of queue) {
      if (now - sighting.at >= lifetime) queue.delete(id);
    }
    return before - queue.size;
  }

  return {
    has: (id: string) => queue.has(id),
    full: () => queue.size === capacity,
    size: () => queue.size,
    enqueue(packet: string, at: number, now: number) {
      if (advance(now) === undefined || !validTime(at) || at > now || now - at >= lifetime ||
          queue.size === capacity || !envelope(packet)) return false;
      const id = packet.slice(0, 32);
      if (queue.has(id)) return false;
      queue.set(id, { packet, at });
      return true;
    },
    pending(now: number): Sighting[] {
      if (advance(now) === undefined) return [];
      return Array.from(queue.values(), ({ packet, at }) => ({ packet, at }));
    },
    ack: (id: string) => queue.delete(id),
    expire: (now: number) => advance(now) ?? 0,
    reset() {
      queue.clear();
      latest = 0;
    },
  };
}
