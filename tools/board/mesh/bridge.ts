// SPDX-License-Identifier: MPL-2.0
import { port, lines, usbPort } from './serial.ts';
export { lines } from './serial.ts';
import { randomInt } from 'node:crypto';
import { bench, help } from './bench.ts';
import { stdin, stderr } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { session, type Config } from './session.ts';

const usage = 'node tools/board/mesh/bridge.ts --enable --tasc PORT --radio PORT ' +
  '--protocol meshtastic|meshcore [--consume-inbox] [--gps PORT | --onboard-gps] [--gps-baud BAUD] [--allow-sos]';
export function options(args: string[]) {
  const { values: v, tokens } = parseArgs({ args, tokens: true, options: {
    enable: { type: 'boolean' }, tasc: { type: 'string' }, radio: { type: 'string' },
    protocol: { type: 'string' }, 'consume-inbox': { type: 'boolean' }, gps: { type: 'string' },
    'onboard-gps': { type: 'boolean' }, 'gps-baud': { type: 'string' }, 'allow-sos': { type: 'boolean' },
  } });
  const names = tokens.filter(t => t.kind === 'option').map(t => t.name);
  const ports = [v.tasc, v.radio, ...(v.gps !== undefined ? [v.gps] : [])];
  const onboard = !!v['onboard-gps'];
  const baud = v['gps-baud'] ?? (onboard ? '38400' : '9600');
  const rates = onboard ? ['38400', '9600'] : ['4800', '9600', '38400', '57600', '115200'];
  if (!v.enable || !v.tasc || !v.radio || new Set(names).size !== names.length ||
      !ports.every(p => p && usbPort(p)) ||
      new Set(ports).size !== ports.length ||
      (v.protocol !== 'meshtastic' && v.protocol !== 'meshcore') ||
      (v.protocol === 'meshcore') !== !!v['consume-inbox'] ||
      (onboard && v.gps !== undefined) || !rates.includes(baud) ||
      (!onboard && !v.gps && (v['allow-sos'] || v['gps-baud'] !== undefined))) throw Error(usage);
  return { protocol: v.protocol, tasc: v.tasc, radio: v.radio, gps: v.gps, onboard,
    baud, allowSOS: !!v['allow-sos'] } satisfies Config & {
      tasc: string; radio: string;
    };
}

// Drain the nonblocking receiver after a human prompt. A single chunk may
// contain an older fix while a later chunk already reports loss of signal.
export function receiverLines(read: () => Buffer) {
  return lines(() => {
    const chunks: Buffer[] = [];
    for (let i = 0; i < 64; i++) {
      const part = read();
      if (!part.length) return Buffer.concat(chunks);
      chunks.push(part);
    }
    throw Error('GNSS input backlog');
  });
}

export function boardProtocol(board: Pick<ReturnType<typeof port>, 'read' | 'write'>) {
  const receive = lines(board.read);
  return async (line: string) => {
    board.write(Buffer.from(line + '\n'));
    const until = performance.now() + 3000;
    while (performance.now() < until) {
      for (const reply of receive()) if (reply.startsWith('BRIDGE ')) return reply;
      await sleep(10);
    }
    throw Error('Board timeout');
  };
}

async function main(config: ReturnType<typeof options>) {
  if (!stdin.isTTY || !stderr.isTTY || !['darwin', 'linux'].includes(process.platform))
    throw Error('Interactive local terminal required');
  const opened: ReturnType<typeof port>[] = [];
  let running = true;
  const controller = new AbortController();
  const stop = () => { running = false; controller.abort(); };
  const prompts = createInterface({ input: stdin, output: stderr, historySize: 0 });
  prompts.on('SIGINT', stop).on('close', stop);
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  for (const sig of signals) process.on(sig, stop);
  function open(path: string, baud?: string, readOnly?: boolean) {
    const p = port(path, baud, readOnly);
    opened.push(p);
    if (opened.some(other => other !== p && other.id === p.id)) throw Error('Duplicate serial port');
    return p;
  }
  try {
    const board = open(config.tasc), radio = open(config.radio);
    const gps = config.gps ? receiverLines(open(config.gps, config.baud, true).read) : undefined;
    const execute = bench(board);
    let pending = '', busy = false;
    prompts.on('line', line => {
      if (line === 'quit') return stop();
      if (pending || busy || line.length > 32) stderr.write('Busy or invalid input. Command discarded.\n');
      else pending = line;
    });
    stderr.write('Local broadcast bridge, channel 0. No delivery assurance. Ctrl-C to stop.\n');
    stderr.write(help + '\n');
    await session(config, {
      read: radio.read, write: radio.write, gps, running: () => running, now: Date.now,
      command: boardProtocol(board),
      async control() {
        if (!pending) return;
        const command = pending;
        pending = '';
        busy = true;
        try { stderr.write(await execute(command) + '\n'); }
        finally { busy = false; }
      },
      async confirm(text, emergency, until) {
        const expected = (emergency ? 'SEND SOS ' : 'SEND ') + randomInt(100000, 1000000);
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(Math.max(0, until - Date.now()))]);
        const label = emergency ? 'Public location alert. This cannot contact emergency services.' : 'Public text.';
        try {
          const response = await prompts.question(label + ' Channel 0: ' + JSON.stringify(text) +
            '\nType ' + expected + ' to broadcast once, Enter to cancel: ', { signal });
          return response === expected;
        } catch { return false; }
      },
    });
  } finally {
    prompts.close();
    for (const sig of signals) process.off(sig, stop);
    for (const p of opened.reverse()) {
      try { p.close(); } catch { process.exitCode = 1; }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(options(process.argv.slice(2))); }
  catch {
    stderr.write('Bridge stopped. Check options, terminal and serial connections. No retries.\n' + usage + '\n');
    process.exitCode = 1;
  }
}
