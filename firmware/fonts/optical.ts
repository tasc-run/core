// Tasc Terminal artwork reserved under the Tasc brand policy.
// Small strikes use single-pixel stems. Hex digits encode scanlines on a
// six-column grid, left to right. Avoid losing counters by sampling thick stems.
import type { Drawing } from './terminal.ts';

const small: Record<string, string> = {
  a:'1e01011f21211f', b:'20202e31212121312e', c:'1e21202020211e', d:'03011d23212121231d',
  e:'1e21213f20211e', f:'0708083e0808080808', g:'1d232121231d01011e', h:'20202e312121212121',
  i:'08001808080808081c', j:'020006020202020202221c', k:'202021222438242221', l:'180808080808080807',
  m:'36292929292929', n:'2e312121212121', o:'1e21212121211e', p:'3e21212121312e2020',
  q:'1d23212121231d0101', r:'2e312020202020', s:'1e21201e01211e', t:'08083e080808080807',
  u:'2121212121231d', v:'21212112120c0c', w:'21212929292916', x:'2121120c122121',
  y:'21212121231d01011e', z:'3f01020408103f',
  A:'0c121221213f212121', B:'3e2121213e2121213e', C:'1e212020202020211e', D:'3c222121212121223c',
  E:'3f2020203e2020203f', F:'3f2020203e20202020', G:'1e212020272121211e', H:'212121213f21212121',
  I:'3e080808080808083e', J:'0f020202020222221c', K:'212224283028242221', L:'20202020202020203f',
  M:'21332d2d2121212121', N:'213131292925232321', O:'1e212121212121211e', P:'3e2121213e20202020',
  Q:'1e212121212125221d', R:'3e2121213e24222121', S:'1e2120201e0101211e', T:'3e0808080808080808',
  U:'21212121212121211e', V:'212121212112120c0c', W:'212121212129292916', X:'212112120c12122121',
  Y:'222222140808080808', Z:'3f010204040810203f',
  0:'1e2121212d2121211e', 1:'08182808080808083e', 2:'1e210101020408103f', 3:'3f0102040e0101211e',
  4:'02060a12223f020202', 5:'3f20203e010101211e', 6:'0e10202e312121211e', 7:'3f0102020404080810',
  8:'1e2121211e2121211e', 9:'1e212121231d01021c',
  '.':'0c0c', ',':'0c0c08', ':':'0c0c0000000c0c', ';':'0c0c0000000c0c08',
  '!':'080808080808000808', '?':'1e2101020404000404', '/':'0101020204040808101020',
  '-':'1e', '+':'04043e0404', '=':'3f00003f', ' ':'00',
};
const marks: Record<string, number[]> = {
  '\u0300':[16,8], '\u0301':[2,4], '\u0302':[12,18], '\u0308':[18,0], '\u0303':[26,22],
};

export function optical(char: string, master: Drawing, width: number, size: number): Drawing {
  if (size === 17) return master;
  const [base, mark] = char.normalize('NFD');
  if (size <= 14 && small[base] && (!mark || mark in marks || mark === '\u0327')) {
    const data = small[base].match(/../g)!.map(v => parseInt(v, 16));
    const descender = 'gpqyj'.includes(base) ? 2 : ',;/'.includes(base) ? 1 : 0;
    let top = data.length - descender;
    if (size === 14 && /[a-zA-Z0-9]/.test(base)) {
      // Extend vertical runs away from joins, crossbars and the dots on i and j.
      const indices = top === 9 ? [6, 2] : [4];
      for (const i of indices) data.splice(i, 0, data[i]);
      top += indices.length;
    }
    if (mark === '\u0327') data.push(4, 8);
    else if (mark) {
      if (base === 'i') { data.splice(0, 2); top -= 2; }
      data.unshift(...marks[mark], 0);
      top += 3;
    }
    if ('-+='.includes(base)) top += Math.floor((size - 3 - top) / 2);
    const rows = data.map(bits => ('.' + bits.toString(2).padStart(6,'0').replaceAll('0','.').replaceAll('1','#')).padEnd(width,'.'));
    return { rows, top };
  }
  const { rows, top } = master;
  const bearing = Math.round(top * size / 17);
  const height = bearing + Math.round((rows.length - top) * size / 17);
  const wide = rows.some(row => row[1] === '#' || row[10] === '#');
  const resized = Array.from({length:height}, (_, j) => {
    const row = rows[Math.floor((j + .5) * rows.length / height)];
    // Preserve both stems of the native eight-column drawings at 15 px.
    if (width === 10 && !wide) return row.slice(1,11);
    return Array.from({length:width}, (_, i) => row[Math.floor((i + .5) * 12 / width)]).join('');
  });
  return { rows: resized, top: bearing };
}
