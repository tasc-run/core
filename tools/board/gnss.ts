// SPDX-License-Identifier: MPL-2.0
// Status-only receiver run on an already unlocked USB development console.
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { lines, port, usbPort } from './mesh/serial.ts';
import type { Wire } from './mesh/bench.ts';

export async function inspectReceiver(board: Wire, baud: '9600' | '38400', signal: AbortSignal,
                                      report: (state: string) => void) {
  const receive = lines(board.read);
  async function ask(op: string) {
    board.write(Buffer.from('board ' + op + '\n'));
    const end = performance.now() + 3000;
    while (performance.now() < end) {
      for (const line of receive()) if (line.startsWith('BOARD ')) return line;
      await sleep(20);
    }
    throw Error('Receiver timeout');
  }
  if (await ask(baud === '9600' ? 'gps 9600' : 'gps on') !== 'BOARD OK') throw Error('Receiver unavailable');
  try {
    let previous = '';
    while (!signal.aborted) {
      const result = await ask('status');
      if (!/^BOARD gps=(searching|fresh|stale) utc=(paired|none)$/.test(result)) throw Error('Receiver stopped');
      if (result !== previous) report(result.slice(6));
      previous = result;
      await sleep(1000, undefined, { signal }).catch(error => { if (!signal.aborted) throw error; });
    }
  } finally {
    if (await ask('gps off') !== 'BOARD OK') throw Error('Receiver stop unconfirmed');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [path, rate = '38400', ...extra] = process.argv.slice(2);
  if (!process.stderr.isTTY || !usbPort(path) || extra.length || (rate !== '38400' && rate !== '9600')) {
    console.error('Usage: node tools/board/gnss.ts /dev/cu.usbmodemEXAMPLE [38400|9600]');
    process.exitCode = 2;
  } else {
    const controller = new AbortController();
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => controller.abort());
    try {
      const board = port(path);
      try {
        console.error('Starting receiver status. Ctrl-C to stop.');
        await inspectReceiver(board, rate, controller.signal, state => console.error(state));
        console.error('Receiver stopped.');
      } finally { board.close(); }
    } catch {
      console.error('Check USB, unlock, power policy and receiver state. Power off if stop was not confirmed.');
      process.exitCode = 1;
    }
  }
}
