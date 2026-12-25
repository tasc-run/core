// SPDX-License-Identifier: MPL-2.0
import { execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readSync, writeSync } from 'node:fs';

export function port(path: string, baud = '115200', readOnly = false) {
  const fd = openSync(path, (readOnly ? constants.O_RDONLY : constants.O_RDWR) |
    constants.O_NOCTTY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  const stty = (...args: string[]) => execFileSync('stty', args, { stdio: [fd, 'pipe', 'pipe'] }).toString().trim();
  let original = '';
  function close() {
    try { if (original) stty(original); } finally { closeSync(fd); }
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isCharacterDevice()) throw Error('Expected USB serial port');
    original = stty('-g');
    stty(baud, 'raw', '-echo', '-hupcl', 'clocal', 'min', '1', 'time', '0');
    return {
      id: stat.rdev, close,
      read() {
        const chunk = Buffer.alloc(1024);
        try {
          const n = readSync(fd, chunk, 0, chunk.length, null);
          if (!n) throw Error('Serial disconnected');
          return chunk.subarray(0, n);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'EAGAIN') return chunk.subarray(0, 0);
          throw e;
        }
      },
      write(payload: Buffer) {
        if (readOnly || writeSync(fd, payload) !== payload.length) throw Error('Serial write failed');
      },
    };
  } catch (error) { close(); throw error; }
}

export function lines(read: () => Buffer) {
  let partial = '', discard = false;
  return () => {
    const result = [];
    for (const byte of read()) {
      if (byte === 13 || byte === 10) {
        if (!discard && partial) result.push(partial);
        partial = '';
        discard = false;
      } else if (byte < 32 || byte > 126 || partial.length >= 152) discard = true;
      else if (!discard) partial += String.fromCharCode(byte);
    }
    return result;
  };
}

export const usbPort = (path: string) => /^\/dev\/(?:cu\.usb[\w.-]+|tty(?:USB|ACM)\d+)$/i.test(path);
