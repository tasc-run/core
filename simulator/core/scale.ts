// SPDX-License-Identifier: MPL-2.0
// Measure the available enclosure, independent of the selected preview scale.
const panel = document.querySelector<HTMLElement>('.display-scale')!;
const surface = document.getElementById('screen')!;
const choices = panel.querySelectorAll<HTMLButtonElement>('[data-scale]');
const ruler = document.getElementById('calibration')!;
const width = document.getElementById('panel-width') as HTMLInputElement;
const readout = document.getElementById('scale-readout') as HTMLOutputElement;

function resize() {
  const size = width.valueAsNumber;
  document.documentElement.style.setProperty('--panel-width', size + 'px');
  readout.value = size + ' CSS px wide';
}

for (const choice of choices) {
  choice.onclick = () => {
    for (const other of choices) other.setAttribute('aria-pressed', String(other === choice));
    surface.dataset.scale = choice.dataset.scale;
    ruler.hidden = choice.dataset.scale !== 'ruler';
  };
}
// Keep native summary, button and slider keystrokes out of Core navigation.
panel.addEventListener('keydown', event => event.stopPropagation());
width.oninput = resize;
new ResizeObserver(([entry]) => {
  width.max = String(Math.floor(entry.contentRect.width * 47.04 / 66));
  resize();
}).observe(document.querySelector('.console')!);

export {};
