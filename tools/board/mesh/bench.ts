// SPDX-License-Identifier: MPL-2.0
import { setTimeout as sleep } from 'node:timers/promises';
import { lines } from './serial.ts';

export type Wire = { read(): Buffer; write(bytes: Buffer): void };
const actions = { trail: 'RLO', mesh: 'MCRNBSXK', 'find-me': 'MCLOKXRS' } as const;
export type App = keyof typeof actions;
export function isApp(id: string): id is App { return Object.hasOwn(actions, id); }

export function transport(board: Wire) {
  const receive = lines(board.read);
  async function exchange(request: string, end: string) {
    const bytes = Buffer.from(request + '\n');
    if (bytes.length > 128) throw Error('UART command too long');
    board.write(bytes);
    const until = performance.now() + 10000;
    const replies = [];
    while (performance.now() < until) {
      for (const line of receive()) {
        if (line.startsWith(end)) return replies;
        if (/^(PM |WIDGET |EVENT ERROR|NO EVENT)/.test(line)) replies.push(line);
        if (replies.length > 8) throw Error('Unexpected firmware response');
      }
      await sleep(10);
    }
    throw Error('Board timeout');
  }
  return {
    async pm(cmd: string) {
      const replies = await exchange('pm ' + cmd, 'PM END');
      return replies.includes('PM OK') && !replies.some(s => s.startsWith('PM ERROR'));
    },
    async status(input = '') {
      return exchange(input + 'event-status\nprefs', 'DISPLAY ');
    },
  };
}

function field(value: string) {
  if (value === '-') return '';
  if (!/^(?:[0-9a-f]{2}){1,20}$/.test(value)) throw Error('Malformed widget');
  const text = Buffer.from(value, 'hex').toString('latin1');
  if (!/^[ -~]+$/.test(text)) throw Error('Malformed widget');
  return text;
}

export const help = 'launch trail|mesh|find-me, key LETTER, paste TEXT (Mesh), show, help, quit';
export function bench(board: Wire) {
  const wire = transport(board);
  let current: App | undefined;
  return async (line: string) => {
    let input = '';
    if (line === 'help') return help;
    if (line.startsWith('launch ') && isApp(line.slice(7))) {
      const id = line.slice(7) as App;
      current = undefined;
      if (!await wire.pm('launch ' + id)) return 'Launch rejected.';
      current = id;
    } else if (!current) return 'Launch one of the three apps first.';
    else if (/^key [A-Z]$/.test(line) && actions[current].includes(line[4])) {
      input = 'key-' + line.charCodeAt(4) + '\n';
    } else if (current === 'mesh' && /^paste [ -~]{1,16}$/.test(line)) {
      input = 'paste-' + Buffer.from(line.slice(6)).toString('hex') + '\n';
    } else if (line !== 'show') return 'Invalid command. Type help.';
    const replies = await wire.status(input);
    const widget = replies.find(s => s.startsWith('WIDGET '))?.split(' ');
    if (!widget || widget.length !== 9 || widget[1] !== current || field(widget[5]) !== actions[current]) {
      current = undefined;
      return 'Unexpected foreground app. Launch again.';
    }
    if (replies.includes('EVENT ERROR')) return 'Action rejected.';
    if (line !== 'show') return current + ' ready. Type show to view.';
    const [, , focus, , , , title, value, caption] = widget;
    if (!/^\d$/.test(focus) || !actions[current][Number(focus)]) throw Error('Invalid focus');
    return [field(title), field(caption), field(value), 'keys ' + actions[current] +
      ', focus ' + actions[current][Number(focus)]].join(' | ');
  };
}
