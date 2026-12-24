import arrows from './arrows.json' with { type: 'json' };
import metrics from './components.json' with { type: 'json' };
import { resolveTheme, type Theme } from '../theme.ts';

const { control, select, button, row, status, focus } = metrics;
const escapeText = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function statusLabel(x: number, center: number, label: string, theme: Theme) {
  return `<rect x="${x}" y="${center - status.marker / 2}" width="${status.marker}" height="${status.marker}" fill="${theme.accent}" aria-hidden="true"/>
    <text x="${x + status.marker + status.gap}" y="${center}" dominant-baseline="central" font-family="monospace" font-size="${status.size}" letter-spacing=".055em">${escapeText(label.toUpperCase())}</text>`;
}

function linkArrow(right: number, center: number, color: string, direction: 'external' | 'forward') {
  const size = button.arrowSize;
  return `<svg x="${right - size}" y="${center - size / 2}" width="${size}" height="${size}" viewBox="${arrows.viewBox}" aria-hidden="true"><path d="${arrows[direction]}" stroke="${color}" stroke-width="${arrows.strokeWidth}" fill="none"/></svg>`;
}

interface RowOptions { selected?: boolean; number?: string; link?: boolean }

export function listRow(x: number, top: number, width: number, label: string, theme: Theme,
                        { selected = false, number, link = false }: RowOptions = {}) {
  const center = top + row.height / 2;
  const leading = selected ? '✓' : number;
  const start = leading ? x + row.size + row.gap : x;
  const colors = metrics.states[theme.mode];
  const lines = [
    `<g font-size="${row.size}" dominant-baseline="central">`,
    `      <path d="M${x} ${top}h${width}" stroke="${colors.line}" stroke-width="${control.stroke}"/>`,
  ];
  if (leading) {
    const color = selected ? theme.foreground : colors.muted;
    lines.push(`      <text x="${x}" y="${center}" fill="${color}" font-size="${control.size}">${escapeText(leading)}</text>`);
  }
  lines.push(`      <text x="${start}" y="${center}" font-weight="${selected ? 500 : 400}">${escapeText(label)}</text>`);
  if (link) lines.push('      ' + linkArrow(x + width, center, theme.foreground, 'external'));
  lines.push('    </g>');
  return lines.join('\n');
}

function themeSelector(x: number, top: number, theme: Theme, focused: boolean) {
  const left = x - select.width;
  const center = top + control.height / 2;
  const right = x - select.arrowInset;
  const ring = focus.offset + focus.width / 2;
  const stroke = control.stroke;
  return `<g font-size="${control.size}" font-weight="400" dominant-baseline="central">
      <text x="24" y="${center}">Theme</text>${focused ? `
      <rect x="${left - ring}" y="${top - ring}" width="${select.width + 2 * ring}" height="${control.height + 2 * ring}" rx="${control.radius + ring}" fill="none" stroke="${metrics.states[theme.mode].focus}" stroke-width="${focus.width}"/>` : ''}
      <rect x="${left + stroke / 2}" y="${top + stroke / 2}" width="${select.width - stroke}" height="${control.height - stroke}" rx="${control.radius - stroke / 2}" fill="none" stroke="${theme.foreground}" stroke-width="${stroke}"/>
      <text x="${left + control.inset}" y="${center}">System</text>
      <path d="M${right - select.arrowWidth} ${center - select.arrowHeight / 2}l${select.arrowWidth / 2} ${select.arrowHeight} ${select.arrowWidth / 2} -${select.arrowHeight}" stroke="${theme.foreground}" stroke-width="${select.arrowStroke}" fill="none"/>
    </g>`;
}

function actionButton(x: number, top: number, theme: Theme) {
  const center = top + control.height / 2;
  const right = x + button.width - control.inset;
  return `<rect x="${x}" y="${top}" width="${button.width}" height="${control.height}" rx="${control.radius}" fill="${theme.foreground}"/>
    <g fill="${theme.canvas}" font-weight="500" dominant-baseline="central">
      <text x="${x + control.inset}" y="${center}" font-size="${control.size}">Try the experiment</text>
      ${linkArrow(right, center, theme.canvas, 'forward')}
    </g>`;
}

export function renderComponents(system: string, { focused = true, selected = true } = {}) {
  const theme = resolveTheme('system', system);
  const x = 24;
  const width = 320;
  const rowTop = 60 + 2 * (control.height + x);
  const height = rowTop + 2 * row.height + 20;
  const state = [focused && 'Theme selector focused', selected && 'Core selected'].filter(Boolean).join('. ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title description">
  <title id="title">Tasc controls in ${theme.mode} mode</title>
  <desc id="description">Early development. Theme set to System. Try the experiment. Core and Specs. ${state}</desc>
  <rect width="${width}" height="${height}" fill="${theme.canvas}"/>
  <g fill="${theme.foreground}" font-family="${metrics.font}">
    ${statusLabel(x, x + status.marker / 2, 'Early development', theme)}
    ${themeSelector(width - x, 60, theme, focused)}
    ${actionButton(x, 60 + control.height + x, theme)}
    ${listRow(x, rowTop, width - x * 2, 'Core', theme, { selected, link: true })}
    ${listRow(x, rowTop + row.height, width - x * 2, 'Specs', theme, { link: true })}
  </g>
</svg>\n`;
}
