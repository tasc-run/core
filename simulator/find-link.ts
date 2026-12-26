// SPDX-License-Identifier: Apache-2.0
// Local Tasc Find simulation. All times use the same virtual clock in seconds.
export type Fix = { latE5: number; lonE5: number; accuracyM: number };
type Report = { kind: 'device' | 'witness'; fix: Fix; at: number };
type Beacon = { id: string; publicKey: string };
type Entry = { issued: number; device: CryptoKey; witness: CryptoKey; sealed: boolean };

const lifetime = 900;
const version = 1, device = 1, witness = 2;
const headerBytes = 30, publicBytes = 65, payloadBytes = 14, tagBytes = 16;
const deviceBytes = headerBytes + payloadBytes + tagBytes;
const curve = { name: 'ECDH', namedCurve: 'P-256' };
const aes = { name: 'AES-GCM', length: 256 };

function validTime(value: number) {
  return Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
}

function validFix(fix: Fix) {
  return fix && Number.isInteger(fix.latE5) && Math.abs(fix.latE5) <= 9000000 &&
    Number.isInteger(fix.lonE5) && Math.abs(fix.lonE5) <= 18000000 &&
    Number.isInteger(fix.accuracyM) && fix.accuracyM >= 1 && fix.accuracyM <= 65535;
}

function encode(fix: Fix, at: number) {
  if (!validTime(at) || !validFix(fix)) throw Error('Invalid simulated sighting');
  const bytes = new DataView(new ArrayBuffer(payloadBytes));
  bytes.setUint32(0, at);
  bytes.setInt32(4, fix.latE5);
  bytes.setInt32(8, fix.lonE5);
  bytes.setUint16(12, fix.accuracyM);
  return bytes.buffer;
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function decode(source: string, length: number) {
  if (typeof source !== 'string' || source.length !== length * 2 || /[^0-9a-f]/.test(source))
    throw Error('Invalid Find envelope');
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) bytes[i] = parseInt(source.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

async function witnessKey(privateKey: CryptoKey, peer: Uint8Array<ArrayBuffer>, id: Uint8Array<ArrayBuffer>) {
  if (peer[0] !== 4) throw Error('Expected uncompressed P-256 point');
  const publicKey = await crypto.subtle.importKey('raw', peer, curve, false, []);
  const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256);
  try {
    const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
    const info = new TextEncoder().encode('tasc-find-witness-v1');
    return await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: id, info },
      base, aes, false, ['encrypt', 'decrypt']);
  } finally { new Uint8Array(secret).fill(0); }
}

function params(header: Uint8Array<ArrayBuffer>) {
  return { name: 'AES-GCM', iv: header.subarray(18, 30), additionalData: header, tagLength: 128 };
}

async function encrypt(id: Uint8Array<ArrayBuffer>, key: CryptoKey, data: ArrayBuffer, sender?: Uint8Array) {
  const header = new Uint8Array(headerBytes + (sender ? publicBytes : 0));
  header.set(id);
  header[16] = version;
  header[17] = sender ? witness : device;
  crypto.getRandomValues(header.subarray(18, 30));
  if (sender) header.set(sender, headerBytes);
  const sealed = await crypto.subtle.encrypt(params(header), key, data);
  return hex(header) + hex(new Uint8Array(sealed));
}

// Only the public beacon crosses this boundary. Anyone who heard it can report
// an approximate location. A witness has no proof of the device's position.
export async function sealWitness({ id, publicKey }: Beacon, fix: Fix, now: number) {
  const data = encode(fix, now);
  const token = decode(id, 16);
  const recipient = decode(publicKey, publicBytes);
  const pair = await crypto.subtle.generateKey(curve, false, ['deriveBits']);
  const key = await witnessKey(pair.privateKey, recipient, token);
  const sender = await crypto.subtle.exportKey('raw', pair.publicKey);
  return encrypt(token, key, data, new Uint8Array(sender));
}

export async function createFindOwner() {
  const active = new Map<string, Entry>();
  let generation = 0;

  // A stale device handle should retain only a token, never the owner's keys.
  function deviceHandle(id: string, publicKey: string, epoch: number) {
    async function seal(fix: Fix) {
      const entry = active.get(id);
      if (!entry || generation !== epoch || entry.sealed) throw Error('Find ticket unavailable');
      const data = encode(fix, entry.issued);
      entry.sealed = true;
      const packet = await encrypt(decode(id, 16), entry.device, data);
      if (active.get(id) !== entry) throw Error('Find ticket unavailable');
      return packet;
    }
    return { id, publicKey, seal };
  }

  async function issue(now: number) {
    if (!validTime(now)) throw Error('Invalid Find time');
    const start = generation;
    const token = crypto.getRandomValues(new Uint8Array(16));
    const id = hex(token);
    const pair = await crypto.subtle.generateKey(curve, false, ['deriveBits']);
    const publicKey = hex(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
    const key = await crypto.subtle.generateKey(aes, false, ['encrypt', 'decrypt']);
    if (generation !== start) throw Error('Find session reset');
    for (const [name, entry] of active) if (now - entry.issued >= lifetime) active.delete(name);
    if (active.size >= 32 || active.has(id)) throw Error('Find ticket unavailable');
    active.set(id, { issued: now, device: key, witness: pair.privateKey, sealed: false });
    return deviceHandle(id, publicKey, start);
  }

  async function open(packet: string, now: number): Promise<Report | null> {
    if (!validTime(now) || typeof packet !== 'string' ||
        (packet.length !== deviceBytes * 2 && packet.length !== (deviceBytes + publicBytes) * 2)) return null;
    const id = packet.slice(0, 32);
    const entry = active.get(id);
    if (!entry || now < entry.issued) return null;
    if (now - entry.issued >= lifetime) {
      active.delete(id);
      return null;
    }
    try {
      const fromWitness = packet.length > deviceBytes * 2;
      const bytes = decode(packet, deviceBytes + (fromWitness ? publicBytes : 0));
      if (bytes[16] !== version || bytes[17] !== (fromWitness ? witness : device)) return null;
      const header = bytes.subarray(0, fromWitness ? headerBytes + publicBytes : headerBytes);
      const key = fromWitness
        ? await witnessKey(entry.witness, header.subarray(headerBytes), header.subarray(0, 16))
        : entry.device;
      const data = new DataView(await crypto.subtle.decrypt(params(header), key, bytes.subarray(header.length)));
      const at = data.getUint32(0);
      const fix = { latE5: data.getInt32(4), lonE5: data.getInt32(8), accuracyM: data.getUint16(12) };
      if (at < entry.issued || at > now || (!fromWitness && at !== entry.issued) || !validFix(fix)) return null;
      // Concurrent deliveries or a reset during decryption may have retired this ticket.
      if (active.get(id) !== entry) return null;
      active.delete(id);
      return { kind: fromWitness ? 'witness' : 'device', fix, at };
    } catch { return null; }
  }

  return { issue, open, reset() { generation++; active.clear(); } };
}
