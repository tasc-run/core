// SPDX-License-Identifier: MPL-2.0
// Generate the display only. The physical keyboard and simulator controls stay in index.html.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseViews, type Element } from '../src/ui/parse.ts';

function render({ tag, props, children }: Element, indent: string): string {
  function get(key: string) {
    const raw = props.get(key);
    if (!raw?.startsWith('"')) throw Error(tag + ' needs a literal ' + key);
    props.delete(key);
    return raw.slice(1, -1).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  }
  function container(open: string, close: string) {
    if (!children.length) throw Error('Empty ' + tag);
    const inner = indent + '  ';
    return [open, ...children.map(child => inner + render(child, inner)), indent + close].join('\n');
  }
  if (children.length && !['Running', 'Stack', 'Grid'].includes(tag)) throw Error('Unexpected children in ' + tag);
  let html: string;
  switch (tag) {
    case 'Splash':
      html = `<div id="splash"><span class="wordmark" role="img" aria-label="Tasc"></span><small>${get('label')}</small></div>`;
      break;
    case 'Running':
      html = container('<div id="running" hidden>', '</div>');
      break;
    case 'Toolbar':
      html = [
        '<div class="bar">',
        '  <button id="back" disabled aria-label="Back" title="Back · Alt + Backspace"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12H3M11 4L3 12L11 20"/></svg></button>',
        `  <h1 id="page" tabindex="-1" aria-live="polite">${get('label')}</h1>`,
        '  <button id="home" disabled aria-label="Home" title="Home · Alt + Enter"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11 12 3 21 11V21H15V14H9V21H3Z"/></svg></button>',
        '</div>',
      ].join('\n' + indent);
      break;
    case 'List': html = `<div id="${get('bind')}"></div>`; break;
    case 'Stack': html = container(`<section id="${get('bind')}" hidden>`, '</section>'); break;
    case 'InputField':
      html = `<textarea id="${get('bind')}" inputmode="none" aria-label="${get('label')}" placeholder="${get('placeholder')}" spellcheck="false"></textarea>`;
      break;
    case 'Status':
      html = `<p id="${get('bind')}" role="status">${props.has('label') ? get('label') : ''}</p>`;
      break;
    case 'Time': html = `<time id="${get('bind')}"></time>`; break;
    case 'Text':
      html = `<p id="${get('bind')}"></p>`;
      if (props.has('caption')) html += `<small id="${get('caption')}"></small>`;
      break;
    case 'Output': html = `<output id="${get('bind')}" aria-live="off"></output>`; break;
    case 'Select': {
      const aria = props.has('accessible') ? ` aria-label="${get('accessible')}"` : '';
      html = `<label class="picker">${get('label')} <span class="select"><select id="${get('bind')}"${aria}></select></span></label>`;
      break;
    }
    case 'Grid':
      if (!children.length || children.some(child => child.tag !== 'Button')) throw Error('Grid needs buttons');
      html = `<div class="actions">${children.map(child => render(child, '')).join('')}</div>`;
      break;
    case 'Button': html = `<button id="${get('action')}">${get('label')}</button>`; break;
    case 'Footer': html = `<div class="status"><span id="${get('left')}"></span><time id="${get('right')}"></time></div>`; break;
    default: throw Error('Unknown cartridge component ' + tag);
  }
  if (props.size) throw Error('Unexpected property on ' + tag);
  return html;
}

export function renderCartridges(source: string, page: string) {
  const views = parseViews(source);
  if (views.length !== 1 || views[0].name !== 'Cartridges' || views[0].args.trim()) throw Error('Expected Cartridges()');
  const display = /(<div id="screen"[^>]*>\n)[\s\S]*?(?=^        <\/div>\n        <div id="keyboard")/m;
  if (!display.test(page)) throw Error('Cannot locate cartridge display');
  const indent = '          ';
  const body = views[0].root.children.map(child => indent + render(child, indent)).join('\n');
  return page.replace(display, (_, open) => open + body + '\n');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const page = new URL('./index.html', import.meta.url);
  const source = readFileSync(new URL('./cartridges.tsx', import.meta.url), 'utf8');
  const current = readFileSync(page, 'utf8');
  const result = renderCartridges(source, current);
  if (current !== result) writeFileSync(page, result);
}
