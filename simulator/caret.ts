// SPDX-License-Identifier: MPL-2.0
// Device pixels. The font builder exports these exact positions to firmware.
export const layouts = [
  { size: 12, advance: 8,  pitch: 18, rows: 11, header: 36, top: 41, footer: 245, button: 276, radius: 6, title: 14, caption: 12 },
  { size: 14, advance: 9,  pitch: 21, rows: 9,  header: 40, top: 45, footer: 238, button: 272, radius: 7, title: 15, caption: 12 },
  { size: 15, advance: 10, pitch: 22, rows: 8,  header: 44, top: 50, footer: 234, button: 268, radius: 8, title: 17, caption: 14 },
  { size: 17, advance: 12, pitch: 25, rows: 7,  header: 48, top: 52, footer: 230, button: 264, radius: 9, title: 21, caption: 15 },
];
export const layoutFor = (size: number) => layouts.find(l => l.size === size) ?? layouts[2];

export function homeRows(size: number) {
  const { header } = layoutFor(size);
  const height = 26 + header / 2;
  const step = height + 4;
  return { top: Math.floor((320 - 3 * step - height) / 2), height, step };
}

export function launcherRows(size: number) {
  const { header } = layoutFor(size);
  const height = Math.min(homeRows(size).height, Math.floor((320 - 2 * header) / 6));
  return { top: Math.floor((320 - 6 * height) / 2), height, step: height };
}

// Settings fits seven actions. Power keeps one status row and three controls.
export function settingsRows(_size: number) {
  return { top: 54, height: 29, step: 31 };
}
export function powerRows(size: number) {
  const { top, height, step } = homeRows(size);
  return { top: top + step, height, step };
}

const sizeKey = 'tasc.system.text-size.v1';

export function loadTextSize(storage?: Pick<Storage, 'getItem'>) {
  try {
    return { size: layoutFor(Number(storage?.getItem(sizeKey))).size, saved: !!storage };
  } catch {
    return { size: 15, saved: false };
  }
}

export function saveTextSize(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined, size: number) {
  try {
    storage?.setItem(sizeKey, String(size));
    return storage?.getItem(sizeKey) === String(size);
  } catch {
    return false;
  }
}

// Tasc Terminal advances one cell per scalar. The DOM uses UTF-16.
export function caretAt(text: string, selectionEnd: number, x: number, y: number, size = 15) {
  const { advance, pitch, rows, top } = layoutFor(size);
  const last = rows - 1;
  const starts = [0];
  let active = 0;
  let offset = 0;
  while (offset < text.length) {
    let used = 0, lastSpace = 0;
    while (offset < text.length) {
      const c = text.codePointAt(offset)!;
      used += advance;
      if (c !== 10 && used > 216) {
        offset = lastSpace || offset;
        break;
      }
      offset += c > 0xffff ? 2 : 1;
      if (c === 32) lastSpace = offset;
      if (c === 10) break;
    }
    if (offset === text.length && !text.endsWith('\n')) break;
    if (offset <= selectionEnd) active = starts.length;
    starts.push(offset);
  }
  const row = Math.max(0, active - last) + Math.max(0, Math.min(last, Math.floor((y - top) / pitch)));
  let index = starts[row] ?? text.length, left = 12;
  while (index < (starts[row + 1] ?? text.length)) {
    const c = text.codePointAt(index)!;
    if (c === 10 || x < left + advance / 2) break;
    left += advance;
    index += c > 0xffff ? 2 : 1;
  }
  return index;
}
