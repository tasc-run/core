// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';

// Emit: if (tasc.feature(mask) != expected) unreachable. Mask bytes are
// signed LEB128 immediates for i32.const. Import index 2 follows read/write.
function check(mask, expected) {
  return [0x41, ...mask, 0x10, 2, 0x41, expected, 0x47, 0x04, 0x40, 0x00, 0x0b];
}

const checks = [
  ...check([1], 1), // display, required
  ...check([8], 1), // storage, required
  ...check([2], 1), // keyboard, optional and available
  ...check([4], 0), // touch, available but undeclared
  ...check([0x80, 2], 0), // GNSS, optional but unavailable
  ...check([0x80, 0x20], 1), // e-paper target
  ...check([0x80, 0xc0, 0], 1), // monochrome output
  ...check([0x80, 0x80, 2], 0), // color unsupported
  ...check([0], 0),
  ...check([3], 0), // multiple bits
  ...check([0x80, 0x80, 0x80, 0x80, 0x78], 0), // unknown bit 31
];

// Test fixture for the bundled Rust Notes module only. Its local functions
// call only the original imports, so adding an import shifts export indices
// but leaves the load/save instructions and UTF-8 validator intact.
export function featureProbe(wasm) {
  const output = [...wasm.subarray(0, 8)];
  for (let offset = 8; offset < wasm.length;) {
    const id = wasm[offset++];
    let size = wasm[offset++];
    if (size & 128) size = (size & 127) | (wasm[offset++] << 7);
    const section = Buffer.from(wasm.subarray(offset, offset + size));
    offset += size;
    assert.equal(section.length, size);
    let bytes = section;
    if (id === 2) {
      assert.equal(section[0], 2);
      // Type 2 is the existing save signature (i32) -> i32.
      bytes = [3, ...section.subarray(1), 4, ...Buffer.from('tasc'), 7, ...Buffer.from('feature'), 0, 2];
    } else if (id === 7) {
      for (const [index, name] of ['buffer', 'load', 'save'].entries()) {
        const start = section.indexOf(name + '\0');
        assert.ok(start >= 0);
        const position = start + name.length + 1;
        assert.equal(section[position], index + 2);
        section[position]++;
      }
    } else if (id === 10) {
      // The VM calls buffer() before exposing note storage. Insert the
      // assertions after its empty local declaration vector.
      const [count, bodySize, locals] = section;
      assert.equal(count, 3);
      assert.equal(locals, 0);
      const length = bodySize + checks.length;
      bytes = [count, ...(length < 128 ? [length] : [(length & 127) | 128, length >> 7]), locals, ...checks, ...section.subarray(3)];
    }
    assert.ok(bytes.length < 16384);
    output.push(id);
    if (bytes.length >= 128) output.push((bytes.length & 127) | 128, bytes.length >> 7);
    else output.push(bytes.length);
    output.push(...bytes);
  }
  return Buffer.from(output);
}
