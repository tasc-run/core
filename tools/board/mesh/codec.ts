// SPDX-License-Identifier: MPL-2.0
// Only the documented channel-zero text subset of the two serial protocols.
export type Protocol = 'meshtastic' | 'meshcore';

export function frame(protocol: Protocol, body: Buffer) {
  const mesh = protocol === 'meshtastic';
  if (!body.length || body.length > (mesh ? 512 : 176)) throw Error('Invalid serial frame size');
  const header = mesh ? Buffer.from([0x94, 0xc3, body.length >> 8, body.length & 255])
    : Buffer.from([0x3c, body.length, 0]);
  return Buffer.concat([header, body]);
}

export function decoder(protocol: Protocol) {
  const mesh = protocol === 'meshtastic';
  const header = mesh ? 4 : 3;
  let pending = Buffer.alloc(0);
  return (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    const messages: Buffer[] = [];
    while (pending.length) {
      const start = pending.indexOf(mesh ? 0x94 : 0x3e);
      pending = pending.subarray(start < 0 ? pending.length : start);
      if (pending.length < header) break;
      const length = mesh ? pending.readUInt16BE(2) : pending.readUInt16LE(1);
      if ((mesh && pending[1] !== 0xc3) || !length || length > (mesh ? 512 : 176)) {
        pending = pending.subarray(1);
        continue;
      }
      if (pending.length < header + length) break;
      messages.push(pending.subarray(header, header + length));
      pending = pending.subarray(header + length);
    }
    return messages;
  };
}

function uint(n: number) {
  const bytes = [];
  while (n >= 128) {
    bytes.push((n & 127) | 128);
    n >>>= 7;
  }
  return [...bytes, n];
}

// Parse bounded, non-repeated protobuf fields. Reject malformed or ambiguous
// packets rather than accepting a duplicate channel or oneof discriminator.
function fields(bytes: Buffer) {
  let at = 0;
  const result = new Map<number, number | Buffer | bigint>();
  function take(n: number) {
    if (at + n > bytes.length) throw Error('Truncated field');
    const start = at;
    at += n;
    return bytes.subarray(start, at);
  }
  function variable() {
    let n = 0n;
    for (let shift = 0; shift <= 63; shift += 7) {
      const b = take(1)[0];
      if (shift === 63 && b > 1) break;
      n |= BigInt(b & 127) << BigInt(shift);
      if (b < 128) return n;
    }
    throw Error('Invalid varint');
  }
  while (at < bytes.length) {
    const tag = Number(variable()), id = tag >>> 3;
    if (tag > 0xffffffff || !id || result.has(id)) throw Error('Invalid field');
    switch (tag & 7) {
      case 0: result.set(id, variable()); break;
      case 1: take(8); result.set(id, -1); break; // Skip fixed64, never treat it as a nested message.
      case 2: result.set(id, take(Number(variable()))); break;
      case 5: result.set(id, take(4).readUInt32LE()); break;
      default: throw Error('Unsupported wire type');
    }
  }
  return result;
}

export function printable(text: string) {
  return /^[ -~]{1,48}$/.test(text) && !!text.trim();
}

export function incoming(protocol: Protocol, body: Buffer) {
  let text: string;
  if (protocol === 'meshcore') {
    const offset = body[0] === 8 ? 1 : body[0] === 17 ? 4 : 0;
    if (!offset || body[offset] !== 0 || body[offset + 2] !== 0) return;
    text = body.subarray(offset + 7).toString('latin1');
  } else {
    try {
      const packet = fields(body).get(2);
      if (!Buffer.isBuffer(packet)) return;
      const mesh = fields(packet);
      const decoded = mesh.get(4);
      if (mesh.get(2) !== 0xffffffff || (mesh.get(3) ?? 0n) !== 0n ||
          mesh.has(5) || !Buffer.isBuffer(decoded)) return;
      const data = fields(decoded);
      const payload = data.get(2);
      if (data.get(1) !== 1n || !Buffer.isBuffer(payload)) return;
      text = payload.toString('latin1');
    } catch { return; }
  }
  if (printable(text)) return text;
}

export function outgoing(protocol: Protocol, text: string, seconds: number) {
  if (!printable(text)) throw Error('Invalid channel text');
  const bytes = Buffer.from(text);
  if (protocol === 'meshcore') {
    const header = Buffer.alloc(7);
    header[0] = 3;
    header.writeUInt32LE(seconds, 3);
    return frame(protocol, Buffer.concat([header, bytes]));
  }
  // ToRadio.packet -> MeshPacket.to broadcast, implicit primary channel,
  // decoded Data.portnum TEXT_MESSAGE_APP. All lengths fit one varint byte.
  const data = [8, 1, 18, bytes.length, ...bytes];
  const packet = [21, 255, 255, 255, 255, 34, data.length, ...data];
  return frame(protocol, Buffer.from([10, packet.length, ...packet]));
}

export function companion(protocol: Protocol, nonce: number, write: (bytes: Buffer) => void) {
  const decode = decoder(protocol);
  const control = (...bytes: number[]) => write(frame(protocol, Buffer.from(bytes)));
  let ready = false, draining = false, queried = false;
  function next() { draining = true; control(10); }
  return {
    get ready() { return ready; },
    start() {
      if (protocol === 'meshtastic') control(24, ...uint(nonce));
      else control(1, 0, 0, 0, 0, 0, 0, 0, ...Buffer.from('Tasc'));
    },
    read(chunk: Buffer) {
      const texts = [];
      for (const body of decode(chunk)) {
        if (protocol === 'meshtastic' && !ready) {
          try { ready = fields(body).get(7) === BigInt(nonce); } catch { /* ignore debug bytes */ }
          continue;
        }
        if (protocol === 'meshcore') {
          if (!queried && body[0] === 5) { queried = true; control(22, 3); }
          else if (queried && !ready && body[0] === 13) { ready = true; next(); }
          else if (ready && body[0] === 0x83 && !draining) next();
          else if (draining && body[0] === 10) draining = false;
          else if (draining && [7, 8, 16, 17, 27].includes(body[0])) next();
        }
        const text = ready && incoming(protocol, body);
        if (text) texts.push(text);
      }
      return texts;
    },
    heartbeat() { if (protocol === 'meshtastic') control(58, 0); },
    close() { if (protocol === 'meshtastic') control(32, 1); },
  };
}
