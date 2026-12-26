// SPDX-License-Identifier: MPL-2.0
// Local simulator only. Never persist phone slots or pass them to a cartridge.
type Core = { find(state: number, event: number, phone: number): number };
export type FinderView = { state: number; blocked: boolean; mesh?: boolean; result?: string };
const owner = (state: number) => (state >> 4) & 3;
const phase = (state: number) => state & 15;
const ringing = 64, found = 128;
const actions = { begin: 1, request: 2, approve: 3, cancel: 4, pause: 5, resume: 6, forget: 7,
  return: 8, away: 9, scan: 10, ring: 11, stop: 12, expire: 13, block: 14, clear: 15 };
const results = { request: 'pending', scan: 'found', ring: 'ringing', away: 'away', return: 'nearby', safety: 'alert' };
type PeerAction = keyof typeof results;

export function createFinder(core: Core, clock = () => performance.now()) {
  let state = 0, blocked = false, mesh = false;
  let opened = 0, left = 0, scanned = 0, rang = 0;
  function step(event: keyof typeof actions, phone = 0) {
    const next = core.find(state, actions[event], phone);
    if (next === 0xffffffff) return false;
    state = next;
    if (phase(state) < 3 || phase(state) === 6) mesh = false;
    return true;
  }
  function tick(deny = blocked) {
    const previous = state, wasBlocked = blocked, now = clock();
    blocked = deny;
    if (blocked && state) step('block');
    if ([1, 2].includes(phase(state)) && now - opened >= 60000) step('expire');
    if (phase(state) === 4 && now - left >= 30000) step('expire');
    if ((state & ringing) && now - rang >= 12000) step('stop');
    if ((state & found) && now - scanned >= 15000) step('clear');
    return state !== previous || blocked !== wasBlocked;
  }
  function local(second: boolean) {
    tick();
    if (blocked) return 'back';
    switch (phase(state)) {
      case 0:
        if (second) return 'back';
        if (step('begin')) opened = clock();
        break;
      case 1:
        step('cancel');
        if (second) return 'back';
        break;
      case 2: step(second ? 'approve' : 'cancel'); break;
      case 6: step(second ? 'forget' : 'resume'); break;
      default: step(second ? 'forget' : state & ringing ? 'stop' : 'pause');
    }
    return 'stay';
  }
  function peer(action: PeerAction, phone: number) {
    tick();
    if (blocked || ![1, 2].includes(phone) || !Object.hasOwn(results, action)) return 'unavailable';
    if (action === 'safety') return phase(state) === 5 && phone !== owner(state) ? 'alert' : 'unavailable';
    if (!step(action, phone)) return 'unavailable';
    if (action === 'scan') scanned = clock();
    if (action === 'away') left = clock();
    if (action === 'ring') rang = clock();
    return results[action];
  }
  return {
    tick, local, peer, view: (): FinderView => ({ state, blocked, mesh }),
    toggleMesh() {
      tick();
      if (!blocked && (mesh || phase(state) === 3)) mesh = !mesh;
      return mesh;
    },
    leave() { if ([1, 2].includes(phase(state))) step('cancel'); },
  };
}

export function finderLabels({ state, blocked }: FinderView) {
  const name = 'Phone ' + owner(state);
  if (blocked) return ['Unavailable', 'Pair', 'Back'];
  const status = (state & ringing) ? 'Ringing' : (state & found) ? 'Found nearby' :
    ['Off', 'Pairing open for 60 seconds', name + ' requests pairing', name + ' nearby',
      'Phone away', 'Unwanted tracking alert', 'Paused'][phase(state)];
  const buttons = [['Pair', 'Back'], ['Cancel', 'Back'], ['Reject', 'Allow'], ['Pause', 'Forget'],
    ['Pause', 'Forget'], ['Pause', 'Forget'], ['Resume', 'Forget']][phase(state)];
  return [status, state & ringing ? 'Stop' : buttons[0], buttons[1]];
}

// A short locating pulse, never autoplayed. The device state is still shown
// if Web Audio is unavailable or the browser refuses playback.
function sounder() {
  let audio: AudioContext | undefined;
  let interval: number | undefined;
  function stop() {
    window.clearInterval(interval);
    interval = undefined;
    if (audio) void audio.close().catch(() => {});
    audio = undefined;
  }
  function prime() {
    try {
      audio ??= new AudioContext();
      void audio.resume().catch(stop);
    } catch { stop(); }
  }
  function pulse() {
    if (!audio || audio.state !== 'running') return;
    const oscillator = audio.createOscillator(), gain = audio.createGain(), t = audio.currentTime;
    oscillator.frequency.value = 980;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.055, t + 0.015);
    gain.gain.linearRampToValueAtTime(0, t + 0.24);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(t);
    oscillator.stop(t + 0.25);
  }
  return { prime, stop, ring() {
    if (!audio || interval !== undefined) return;
    pulse();
    interval = window.setInterval(pulse, 1200);
    const current = audio;
    window.setTimeout(() => { if (current === audio) stop(); }, 12000);
  } };
}

export function phonePanel(host: HTMLDetailsElement, send: (action: PeerAction, phone: number) => void) {
  host.innerHTML = '<summary>Tasc Link · Nearby <span></span></summary>' +
    '<p>Simulation only. In Settings → Find my device, choose Pair. Press Request below, then Allow on the device. Restarting clears the link.</p>' +
    '<fieldset><legend>Virtual phone</legend><div><button data-phone="1">Phone 1</button><button data-phone="2">Phone 2</button></div></fieldset>' +
    '<fieldset><legend>Nearby actions</legend><div><button data-peer="request">Request</button><button data-peer="scan">Scan</button><button data-peer="ring">Ring</button></div></fieldset>' +
    '<fieldset><legend>Separation test</legend><div><button data-peer="away">Move away</button><button data-peer="return">Return</button><button data-peer="safety">Safety check</button></div></fieldset>' +
    '<p>Move the paired phone away. After 30 seconds the other phone can check for an alert and ring the device. No locations are collected.</p>' +
    '<output aria-live="polite"></output>';
  const buttons = [...host.querySelectorAll<HTMLButtonElement>('[data-phone]')];
  const output = host.querySelector('output')!;
  const audio = sounder();
  let phone = 1;
  function select(index: number) {
    phone = index;
    buttons.forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.phone) === phone)));
    output.textContent = '';
  }
  select(1);
  buttons.forEach(b => b.onclick = () => select(Number(b.dataset.phone)));
  for (const button of host.querySelectorAll<HTMLButtonElement>('[data-peer]')) {
    button.onclick = () => {
      const action = button.dataset.peer as PeerAction;
      if (action === 'ring') audio.prime();
      send(action, phone);
    };
  }
  const messages: Record<string, string> = {
    pending: 'Check the request on the device.', found: 'Found nearby. Ring within 15 seconds.',
    ringing: 'Ringing for up to 12 seconds. Stop on the device.', away: 'Outside range. Safety check in 30 seconds.',
    nearby: 'Back in range.', alert: 'Separated device nearby. Ring to locate it, then pause on the device.',
    unavailable: 'Unavailable for this phone or device state.',
  };
  window.addEventListener('pagehide', audio.stop);
  let previous = 0;
  return (view: FinderView, disabled: boolean) => {
    const { state, blocked, result } = view;
    for (const b of host.querySelectorAll('button')) b.disabled = disabled || blocked;
    const caption = finderLabels(view)[0];
    const label = host.querySelector('summary span')!;
    if (label.textContent !== caption) label.textContent = caption;
    if (result) output.textContent = messages[result] ?? messages.unavailable;
    else if (blocked) output.textContent = 'Use an awake local device with sensors allowed, saver off and cartridge ejected.';
    else if (previous !== state || output.textContent?.startsWith('Use an awake')) output.textContent = '';
    if (state & ringing) audio.ring();
    else audio.stop();
    previous = state;
  };
}
