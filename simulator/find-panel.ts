// SPDX-License-Identifier: MPL-2.0
import { createFindNetwork, type FindNetwork, type Path, type Route, type Source } from './find-network.ts';

export function findPanel(host: HTMLDetailsElement, route: Route) {
  host.innerHTML = `<summary>Tasc Find · LoRa <span>Off</span></summary>
    <p>Local simulation · No radio. Pair in Find my device, choose Enable LoRa on the T-Deck, then enable both repeaters here.</p>
    <fieldset><legend>Repeaters</legend><div>
      <button data-relay="R1" aria-pressed="false">R1 · Off</button>
      <button data-relay="R2" aria-pressed="false">R2 · Off</button>
    </div></fieldset>
    <fieldset><legend>Location source</legend><div>
      <button data-source="gps">Device GPS</button>
      <button data-source="witness">Witness only</button>
      <button data-source="none">No fix</button>
    </div></fieldset>
    <fieldset><legend>Route to owner</legend><div>
      <button data-path="mesh">Local mesh</button><button data-path="online">Via gateway</button>
      <button data-path="offline">Gateway offline</button><button data-path="gap">R2 out of range</button>
    </div></fieldset>
    <div class="find-line" aria-label="Last transmission path">
      <b>A</b><b>B</b><b>R1</b><b>R2</b><b>G</b><b>E</b>
    </div>
    <p>A is missing. B can report its own position. C opted out. D is unrelated. E is the owner. G holds encrypted reports for up to 15 virtual minutes.</p>
    <div class="find-actions"><button data-run>Send test signal</button><button data-connect>Reconnect</button>
      <button data-time="300">+5 min</button><button data-time="900">+15 min</button></div>
    <output aria-live="polite"></output><p class="find-fix"></p><p class="find-stats"></p>
    <p class="find-log"></p>
    <p>Energy covers simulated radio traffic across the network. The virtual clock advances only with the time buttons. Disable LoRa to clear the session.</p>
    <a href="https://docs.tasc.run/#find-relay" target="_blank" rel="noopener noreferrer">Repeater setup and board choices</a>`;
  let network: FindNetwork | undefined;
  let source: Source = 'gps', path: Path = 'mesh', working = false, paused = false;
  const output = host.querySelector('output')!;
  const label = host.querySelector('summary span')!;
  const line = host.querySelector('.find-line')!;
  function paint() {
    const view = network?.view();
    label.textContent = view ? (view.pending ? view.pending + ' queued' : 'On') : 'Off';
    for (const button of host.querySelectorAll('button')) {
      const relay = button.dataset.relay as 'R1' | 'R2' | undefined;
      const chosen = relay ? !!view?.relays[relay] : button.dataset.source === source || button.dataset.path === path;
      if (relay) button.textContent = relay + (chosen ? ' · On' : ' · Off');
      if (relay || button.dataset.source || button.dataset.path) button.setAttribute('aria-pressed', String(chosen));
      button.disabled = !view || working || paused || (button.hasAttribute('data-connect') && !view.pending);
    }
    for (const node of line.querySelectorAll('b')) {
      node.classList.toggle('visited', !!view?.path.some(name => name === node.textContent));
    }
    const report = view?.report;
    const fix = host.querySelector('.find-fix')!, stats = host.querySelector('.find-stats')!;
    if (view && report) {
      const place = report.kind === 'device' ? 'Device GPS' : 'Witness location only';
      fix.textContent = 'Last sample · ' + place + ' · ' + (report.fix.latE5 / 100000).toFixed(5) + ', ' +
        (report.fix.lonE5 / 100000).toFixed(5) + ' · ±' + report.fix.accuracyM + ' m · ' + (view.time - report.at) + ' s ago';
    } else fix.textContent = view ? 'No location delivered.' : '';
    output.textContent = working ? 'Transmitting…' : view?.result ?? 'Discovery off';
    stats.textContent = view ? view.delivered + ' delivered · ' + view.pending + '/8 queued · ' +
      view.expired + ' expired · ' + view.sent + ' transmissions · ' + view.energyMJ + ' mJ' : '';
    host.querySelector('.find-log')!.textContent = view?.trace.join(' ') ?? '';
  }
  async function act(button: HTMLButtonElement) {
    if (!network || working || paused) return;
    const current = network;
    const data = button.dataset;
    if (data.path) path = data.path as Path;
    else if (data.source) source = data.source as Source;
    else if (data.relay) {
      const relay = data.relay as 'R1' | 'R2';
      network.setRelay(relay, !network.view().relays[relay]);
    } else if (data.time) network.advance(Number(data.time));
    else {
      working = true;
      paint();
      try {
        if (button.hasAttribute('data-connect')) await current.reconnect();
        else await current.run(source, path);
      } catch {
        if (network === current) {
          working = false;
          paint();
          output.textContent = 'Transmission incomplete. Check the device or advance the virtual clock by 15 minutes.';
        }
        return;
      }
      if (network !== current) return;
      working = false;
    }
    paint();
  }
  for (const button of host.querySelectorAll('button')) button.onclick = () => void act(button);
  function update(enabled: boolean, waiting = false) {
    if (!!network === enabled && paused === waiting) return;
    paused = waiting;
    if (!enabled) {
      network?.stop();
      network = undefined;
      working = false;
      source = 'gps';
      path = 'mesh';
    } else if (!network) {
      network = createFindNetwork(route);
      host.open = true;
    }
    paint();
  }
  paint();
  window.addEventListener('pagehide', () => update(false));
  return { update, busy: () => working };
}
