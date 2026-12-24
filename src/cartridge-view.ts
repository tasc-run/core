import { accepts } from './manifest.ts';
import { listRow, statusLabel } from './ui/components.ts';
import metrics from './ui/components.json' with { type: 'json' };
import { resolveTheme } from './theme.ts';

export function renderCartridge(manifest: unknown, preference?: string, system?: string) {
  // The draft grammar restricts every interpolated ID to ASCII letters, digits and hyphens.
  if (!accepts(manifest)) throw new Error('Invalid v0 cartridge manifest');
  const theme = resolveTheme(preference, system);
  const { mode, canvas, foreground } = theme;
  const height = 124 + manifest.applications.length * metrics.row.height;
  const rows = manifest.applications.map((id, index) =>
    listRow(28, 104 + index * metrics.row.height, 464, id, theme, { number: String(index + 1).padStart(2, '0') }));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="520" height="${height}" viewBox="0 0 520 ${height}" role="img" aria-labelledby="title description">
  <title id="title">${manifest.id} cartridge in ${mode} mode</title>
  <desc id="description">Applications in order: ${manifest.applications.join(', ')}.</desc>
  <rect width="520" height="${height}" fill="${canvas}"/>
  <g fill="${foreground}" font-family="${metrics.font}">
    ${statusLabel(28, 32, 'Cartridge', theme)}
    <text x="492" y="37" font-size="14" text-anchor="end">${mode.toUpperCase()}</text>
    <text x="28" y="80" font-size="22" font-weight="bold">${manifest.id}</text>
    ${rows.join('\n    ')}
  </g>
</svg>\n`;
}
