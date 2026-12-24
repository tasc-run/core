// SPDX-License-Identifier: MPL-2.0
const canvas = document.querySelector('canvas');
const ctx = canvas.getContext('2d');
const state = document.querySelector('#state');
const output = document.querySelector('#output');
const keys = { ArrowUp: 'up', ArrowDown: 'down', Enter: 'open', Escape: 'back' };
const buttons = [...document.querySelectorAll('button')];
let busy = false;

function draw(hex) {
  const image = ctx.createImageData(canvas.width, canvas.height);
  if (hex.length * 4 !== canvas.width * canvas.height) throw new Error('Bad frame');
  const ink = [48, 54, 56, 255];
  const paper = [247, 246, 239, 255];
  let offset = 0;
  for (const digit of hex) {
    const value = Number.parseInt(digit, 16);
    for (let mask = 8; mask; mask >>= 1) {
      image.data.set(value & mask ? ink : paper, offset);
      offset += 4;
    }
  }
  ctx.putImageData(image, 0, 0);
}

async function send(key) {
  if (busy) return;
  busy = true;
  state.textContent = 'Reading serial output…';
  try {
    const response = await fetch('/input/' + key, {
      method: 'POST', headers: { 'X-Tasc-Console': '1' },
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error('No frame');
    const { pixels, boot, output: lines } = await response.json();
    draw(pixels);
    output.textContent = [...boot, ...lines].join('\n');
    output.scrollTop = output.scrollHeight;
    state.textContent = 'QEMU connected';
  } catch {
    state.textContent = 'No frame received. Check QEMU and press Home.';
  } finally {
    busy = false;
  }
}

for (const button of buttons) button.addEventListener('click', () => send(button.dataset.key));
document.addEventListener('keydown', event => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
  if (event.key === 'Enter' && event.target.matches('button,summary')) return;
  const command = keys[event.key];
  if (command) {
    event.preventDefault();
    send(command);
  }
});
send('frame');
