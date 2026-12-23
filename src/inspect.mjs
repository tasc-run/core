import { readFileSync } from 'node:fs';
import { accepts } from './manifest.mjs';

const args = process.argv.slice(2);
const vectors = args[0] === '--vectors';
try {
  if (args.length !== (vectors ? 2 : 1)) {
    throw new Error('Usage: node src/inspect.mjs [--vectors] FILE');
  }
  const input = JSON.parse(readFileSync(args.at(-1), 'utf8'));
  if (vectors) {
    if (!Array.isArray(input) || !input.length) throw new Error('Expected test vectors');
    for (const row of input) {
      if (accepts(row.value) !== row.accept) throw new Error('Mismatch: ' + row.case);
    }
    console.log(input.length + ' vectors passed');
  } else {
    if (!accepts(input)) throw new Error('Invalid v0 cartridge manifest');
    console.log(input.id + ': ' + input.applications.join(', '));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
