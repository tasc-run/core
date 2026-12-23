import { accepts } from './manifest.mjs';
import { resolveTheme } from './theme.mjs';

export function renderCartridge(manifest, preference, system) {
  // The draft grammar restricts every interpolated ID to ASCII letters, digits and hyphens.
  if (!accepts(manifest)) throw new Error('Invalid v0 cartridge manifest');
  const { mode, canvas, foreground, accent } = resolveTheme(preference, system);
  const height = 124 + manifest.applications.length * 52;
  const rows = manifest.applications.map((id, index) => {
    const y = 104 + index * 52;
    return `    <path d="M28 ${y}H492" stroke="${foreground}"/>
    <text x="28" y="${y + 32}" font-size="15">${String(index + 1).padStart(2, '0')}</text>
    <text x="80" y="${y + 33}" font-size="19">${id}</text>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="520" height="${height}" viewBox="0 0 520 ${height}" role="img" aria-labelledby="title description">
  <title id="title">${manifest.id} cartridge in ${mode} mode</title>
  <desc id="description">Applications in order: ${manifest.applications.join(', ')}.</desc>
  <rect width="520" height="${height}" fill="${canvas}"/>
  <rect x="28" y="27" width="10" height="10" fill="${accent}" aria-hidden="true"/>
  <g fill="${foreground}" font-family="monospace">
    <text x="48" y="37" font-size="14" letter-spacing="1">CARTRIDGE</text>
    <text x="492" y="37" font-size="14" text-anchor="end">${mode.toUpperCase()}</text>
    <text x="28" y="80" font-size="22" font-weight="bold">${manifest.id}</text>
${rows.join('\n')}
  </g>
</svg>\n`;
}
