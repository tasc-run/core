import { readFileSync } from 'node:fs';
import { renderCartridge } from './cartridge-view.mjs';

const [file, preference, system, ...extra] = process.argv.slice(2);
try {
  if (!file || extra.length || (system && !['light', 'dark'].includes(system))) {
    throw new Error('Usage: node src/preview.mjs FILE [system|light|dark] [light|dark]');
  }
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  process.stdout.write(renderCartridge(manifest, preference, system));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
