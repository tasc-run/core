import { renderComponents } from './components.mjs';

const [mode, ...extra] = process.argv.slice(2);
if (!['light', 'dark'].includes(mode) || extra.length) {
  console.error('Usage: node src/ui/sheet.mjs light|dark');
  process.exitCode = 1;
} else {
  process.stdout.write(renderComponents(mode));
}
