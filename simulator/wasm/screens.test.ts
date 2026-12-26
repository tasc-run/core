// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { featureMask } from '../../firmware/drivers/device.ts';
import { compileUI } from '../../sdk/tsx.ts';
import { createUI } from './ui.ts';

const read = (file: string) => readFileSync(new URL(file, import.meta.url));
const ui = await createUI(Uint8Array.from(read('./ui.wasm')).buffer);
const calculator = compileUI(read('../../examples/calculator/ui.tsx').toString());
const state = { identity: 1, selection: 0, storage: true, note: '' } as const;
const timer = { duration: 1500, remaining: 1500, running: false, writable: true };
const stamp = '2026-12-25 16:45';
const sensors = featureMask(['battery', 'gnss', 'imu']);
const ready = featureMask(['battery', 'gnss']);
const battery = featureMask(['battery']);

// Organizer gives the renderer twelve NUL-terminated fields, including three soft keys.
function sheet(...fields: string[]) {
  const lines = Buffer.alloc(12 * 64);
  fields.forEach((value, row) => lines.write(value, row * 64, 63));
  return lines;
}
const agenda = sheet('Organizer', '  Calendar', '> Clock', '  Tasks', '  Notifications',
  '', '', '', '2 / 4', 'Prev', 'Open', 'Next');
const alert = sheet('Notifications', '', 'Calendar', 'Caffè con Alessandra e Marco',
  '', '25/12 16:45', '', '', '1 / 1', '', 'Dismiss', 'History');

// SHA-256 prefixes of complete 240 × 320 monochrome frames.
// Render and hash immediately. Every call borrows the same framebuffer, including overlays.
function screen(name: string, draw: (size: number) => Uint8Array, expected: string) {
  test('native pixels / ' + name, () => {
    const hashes = expected.split(' ');
    for (const [index, size] of [12, 14, 15, 17].entries()) {
      ui.language(false);
      const frame = draw(size);
      const actual = createHash('sha256').update(frame).digest('hex').slice(0, 16);
      assert.equal(actual, hashes[index], name + ' at ' + size + ' px');
    }
  });
}

screen('Splash', s => ui.system({ ...state, page: 'Splash' }, s),
  '37fbfa2feed09035 37fbfa2feed09035 37fbfa2feed09035 37fbfa2feed09035');
screen('Home', s => ui.system({ ...state, page: 'Home', selection: 5 }, s),
  'dd492706cf935a72 7346a58dd2fa80da 8410b5397f83b83b f4381a4f4dde3e28');
screen('Home / app title', s => ui.launcher(4, s, 'Calculator'),
  '3626530a7f0a8e33 6425c063bf436a71 8b93cbc9f716bf0f 7ded9067487dd5b2');
screen('Home / Italian', s => {
  ui.language(true);
  return ui.launcher(3, s, 'Contacts');
},
  '152bcfbdee9a0a51 cf92924c0cc926c9 09b1a03216d74070 fb8c6f1739b35510');
screen('Status / browser', s => ui.system({ ...state, page: 'Status', storage: false }, s),
  'c0109efb792b0cc9 fae6c2e7a0213f5d ba98aeb46d759ce1 ff9d7e039fc9e7b2');
screen('Status / firmware', s => ui.system({ ...state, page: 'Status', identity: 2 }, s,
  { detail: '98765 B', target: 'esp32s3' }),
  'a004ad008afa91b3 b439b99e24fc5a05 6db039ca1683c3d4 b72345b62d0720f3');
screen('About / browser', s => ui.system({ ...state, page: 'About' }, s),
  '57eaa89067e22f20 a4c29b036ae464e8 9d51c196bbf5a79e 544aeca8f9933b43');
screen('About / firmware', s => ui.system({ ...state, page: 'About' }, s,
  { detail: 'test build', target: 'esp32s3' }),
  '80e0a6abcc81eb5f ae9c62c348198b23 4250af1e9b70a8fb c7061acdbfbaf99c');
screen('Settings / clock', s => ui.system({ ...state, page: 'Settings', selection: 4 }, s),
  '12d364d121133e15 90d875b339ed24d8 b0da2284a4d1fa82 a879365086275993');
screen('Settings / Italian error', s => {
  ui.language(true);
  return ui.system({ ...state, page: 'Settings', selection: 1 }, s, undefined, { theme: 'dark', saved: false });
},
  'ab9dfb4b807973f8 b614307fbd20bfb7 016f16283f0523c0 3bdea0393a4c0d0f');

screen('Settings / find my device', s => ui.system({ ...state, page: 'Settings', selection: 6 }, s),
  '616a5736400afdd0 f43a76abc5af6a31 1124f9646b7fb56c 71c4157fb8e7aded');
screen('Finder / off', s => ui.finder(0, s, 0, false),
  '99055fe696acd077 d81a51b16b6ef0a8 a9739159b92436fb 486ccd2fab47c2d1');
screen('Finder / pending rejection by default', s => ui.finder(0, s, 2 | 32, false),
  'cbb995c3ecb050f5 4f7272e9a4b8c764 4504df5d851a6f48 3bf7a6877fcadb2f');
screen('Finder / found', s => ui.finder(0, s, 3 | 16 | 128, false),
  '4686b888c4f3dca7 6d60178fe5dea3ef c2d8d43395b982df 07c426f30643d845');
screen('Finder / LoRa enabled', s => ui.finder(0, s, 19, false, true),
  '952af06642aa1dd4 ed9175defeb045a2 c669805b2959d2a0 3609417db53bb6a3');
screen('Finder / disable LoRa during alert', s => ui.finder(0, s, 21, false, true),
  '2255e1f7aa553f32 3cb5e0d28b876002 421b020922379abd 57ee283d88f0f275');
screen('Finder / safety alert', s => ui.finder(1, s, 5 | 16, false),
  '3bf7d8ee47727ead e4c8fdb2b4c06352 e5dbacd82100fd5e 233ed28aeedc85b9');
screen('Finder / Italian safety alert with sound', s => {
  ui.language(true);
  return ui.finder(0, s, 5 | 16 | 64, false);
},
  'bd021c05ec1aef9f 4868413847f31d9a 86d55432fd96e97f a0d4bb51e8a4f5f0');
screen('Finder / blocked', s => ui.finder(0, s, 5 | 16, true),
  '599c9f1a5b490a9c c45976f1493e5712 310aa58b177d1512 92c3a630d610f918');

screen('Device / display', s => ui.device(0, s, featureMask(['display', 'epaper']), 0, 0),
  '77d18d5bb6a0cb95 9b88a4cbc91fe9d5 5a4ef7be1c710b06 27ebc40b0cbb7f7e');
screen('Device / sensors', s => ui.device(3, s, sensors, ready, battery),
  '4c742bae8cd166a9 7bb36d97e3fea63f e1ff0adc098b2d68 bb49c141aea1a87e');
screen('Power / charging', s => ui.power(0, s, 8, 76),
  'bf73a370dca00ab6 ab9eb85fb65d6e93 6ad201a1dd1286a3 08838ad51d66ca87');
screen('Power / automatic saver', s => ui.power(1, s, 16 | 32, 5),
  '377831a286689853 05f43ae2d3b1cb61 770f83fa2262e586 39fec73a689b37d5');
screen('Power / unknown battery', s => ui.power(2, s, 64, 255),
  '913b9b9cbe308374 27e37dff6b01c8b2 753a37ae9a3d3d17 ec97a65c8964c06f');
screen('Sleep', s => ui.sleep(s),
  '95e1964fb5e34bdd aa7e47b80ea9fe6e 654013dd886b67ae a507446b37c8809b');

screen('Notes / selection', s => ui({ text: 'Caffè\nMeeting', saved: '', start: 3, end: 9, size: s })!,
  '4c485876eee44f01 601e27d1e6295967 a2a7b9930ee2f354 dccdd89500603d3e');
screen('Notes / read only', s => ui({ text: 'Saved', saved: 'Saved', writable: false, size: s })!,
  '1a28f2ff9db3eb47 b7b7b982e7ff4bcd aac3bfaa2fd5d034 e3a79a371ed9d3c0');
screen('Notes / no storage', s => ui({ text: 'Draft', saved: '', available: false, size: s })!,
  '2d37f383f1365ba5 9507fef06d09cac0 ad8b7bbcbde1a307 ca7ccf327286b057');
screen('Timer / unavailable', s => ui.timer(undefined, s),
  '9c087c85e8ef0d29 7e951abc9232afce 4130a07a30216e9c 797eff7a2c0787fe');
screen('Timer / ready', s => ui.timer(timer, s),
  '4f2fc57cc4f18062 97be483e147c7ced 3a0e26e7ecdfe8ef 097dfaf991f3e32d');
screen('Timer / running', s => ui.timer({ ...timer, remaining: 735, running: true }, s),
  '7925a20314e74a5f 10533f92017ff987 c13c1b0a8e14a260 3129b93490aa726a');
screen('Timer / paused', s => ui.timer({ ...timer, remaining: 42, writable: false }, s),
  '6321f04770b9d2ed 70e5a247575f9f42 4f7c959bcbe63d6d 1d365e5d44552eba');
screen('Timer / complete', s => ui.timer({ ...timer, remaining: 0, error: true }, s),
  '9293ecd3814bec30 43bb3821cdc85994 75ad42aa4c4d19dc fc250cf71d5efb1d');
screen('Calculator / primary focus', s => ui.widgets(calculator, '42', '6 * 7 =', 19, s),
  '1b7686c073350569 75fdadb0bbd97645 e6aa0f387a296256 585664e285815090');
screen('Calculator / digit focus', s => ui.widgets(calculator, '7', '6 *', 4, s),
  '02a927741a92f5bd 7c8e37b052088dba afab421b5d500f84 12032d63ab4aae75');

screen('Organizer / list', s => ui.sheet(agenda, s),
  'a25796c876f9b3e6 f3cee2dbfe94aa33 7b4ad08d97a7a521 0164c3724b805d4d');
screen('Organizer / notification', s => ui.sheet(alert, s),
  'ee798f6cc64ed3f3 34e5b70dde5d6ac4 e5c8c0fd2b565002 bac7f8b40ec22520');
screen('Overlay / pending on Notes', s => {
  ui({ text: 'Draft', saved: '', size: s });
  return ui.pending(s);
},
  '7ca363c4ea157b86 76a38d9d44aa39b0 9648872c370ad81f c552ea3b6c658e31');
screen('Overlay / reminder on Home', s => {
  ui.system({ ...state, page: 'Home' }, s);
  return ui.reminder('Caffè con Alessandra e Marco', stamp, s);
},
  '7636ece692467404 adc01044de2d8c3a 8d2aea38901775cf f89bde8b12eebab7');

screen('Calendar / empty', s => ui.calendar('', '', '', '', 0, 0, s),
  '0323986f3414190e 2de9849f9acfed13 4d269138160bd475 998a6034dac25074');
screen('Calendar / due', s => ui.calendar(stamp, stamp, 'Meeting', '1 / 2', 0, 512, s),
  '899ddcb4d0eb3a07 688e572d3c71ba04 60d2e674a9f5c90b 04f7d4531239789e');
screen('Calendar / title', s => ui.calendar(stamp, stamp, 'Meeting', 'Edit', 1, 255, s),
  '38b8ed1b05922444 dc27141795079a0a 1fa319f73d9a4a91 08acab8690a102c6');
screen('Calendar / date', s => ui.calendar(stamp, stamp, 'Meeting', 'Edit', 2, 60, s),
  'b97008533e2c7249 cac843aaa35c0a51 2c4e9c2c285d7cb6 1ed7a12432f7750c');
screen('Calendar / time', s => ui.calendar(stamp, stamp, 'Meeting', 'Edit', 3, 0, s),
  'e2f4138628e2656f f52a4c7638efaed2 9b3700a5ed1967db 8715d96a7dda1f1e');
screen('Calendar / reminder', s => ui.calendar(stamp, stamp, 'Meeting', 'Edit', 4, 10, s),
  'edbc2b94c6ea4bd1 7fdaa640a8d689f7 1097a26db0cd45f4 eceee885bc51b3a6');
screen('Calendar / delete', s => ui.calendar(stamp, stamp, 'Meeting', 'Delete', 5, 256, s),
  'be4eecbe3343fee2 aa7afd78fdacb04a d2adc94b8045d025 b45fcceb85c5cfa9');
screen('Clock / GPS', s => ui.clock(stamp, 'UTC+01:00', 'GPS fix', 0, true, s),
  '93c8080c82a8d034 a194c2ed6a55fe6b 55ed8f884d985ef0 cb8cd0db89b8f77b');
screen('Clock / zone', s => ui.clock(stamp, 'UTC+01:00', 'Manual', 1, false, s),
  '4d8ecc297518e555 0f5af45535d6e231 d986e690c92445df 5f54f241e1634048');
screen('Clock / date', s => ui.clock('', 'UTC', 'Set date', 2, false, s),
  'fe30239505d36176 55f65144ecdf6e05 36570a59c381f34f cdaf9bf5736fb115');
screen('Clock / time', s => ui.clock(stamp, 'UTC', 'Set time', 3, false, s),
  'edd83224e2cf7c3e e3e714333460f763 1c8cc71415bc23a2 608165951f9a041e');
screen('Clock / save', s => ui.clock(stamp, 'UTC', 'Manual', 4, false, s),
  'c727c054722fb1d6 10d35a14ea6b9676 bdea5e049fbd86c5 32a6708119c50d52');
