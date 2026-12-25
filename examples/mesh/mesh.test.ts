// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parsePackage } from '../../firmware/apps/package.ts';
import { compileUI } from '../../sdk/tsx.ts';

const read = (file: string) => readFileSync(new URL(file, import.meta.url));
const layout = compileUI(read('ui.tsx').toString());
const manifest = JSON.parse(read('app.json').toString());
const pins = {
  rust: '3a27f181a2742a0574e8df8632f12b99312989551f373ac936e71588e7343667',
  go: 'f58ac2a65a488a218988b28525be12617d0d00a267d20f5c105b04340a34923d',
};

async function load(language: keyof typeof pins) {
  const pkg = parsePackage(read(language === 'rust' ? 'dist/mesh.tasc' : 'dist/mesh-go.tasc'));
  assert.equal(pkg.digest, pins[language]);
  assert.deepEqual(pkg.manifest, {...manifest, revision: language === 'rust' ? 1 : 2});
  const radio = { mode: 1, incoming: '', seq: 0, tx: 0, accepted: 1 };
  const writes: [number, number, number][] = [];
  function device(service: number, field: number, value: number) {
    assert.ok(service === 2 || service === 3);
    if (field === 0) return radio.mode;
    if (field === 17) return service === 2 ? radio.seq : 0;
    if (field === 18) return radio.tx;
    if (field >= 1 && field <= 16) return radio.incoming.charCodeAt(value + field - 1) || 0;
    assert.ok(field === 32 || field === 33);
    writes.push([service, field, value]);
    return field === 32 ? 1 : radio.accepted;
  }
  const {instance} = await WebAssembly.instantiate(Uint8Array.from(pkg.wasm).buffer, {tasc: {device}});
  const app = instance.exports as {
    _initialize?(): void; memory: WebAssembly.Memory; tasc_ui(): number; tasc_clipboard(): number;
    tasc_event(kind: number, key: number, state: number): number; tasc_view(state: number, field: number): number;
  };
  app._initialize?.();
  const memory = Buffer.from(app.memory.buffer);
  assert.deepEqual(memory.subarray(app.tasc_ui(), app.tasc_ui()+144), layout);
  const clip = memory.subarray(app.tasc_clipboard(), app.tasc_clipboard()+32);
  function text(field: number) {
    const ptr = app.tasc_view(0,field);
    const end = memory.indexOf(0,ptr);
    assert.ok(end > ptr && end - ptr <= (field === 3 ? 16 : 20));
    return memory.toString('ascii',ptr,end);
  }
  function event(kind: number, key = 0) {
    app.tasc_event(kind,key,0);
    return {caption:text(4), value:text(3)};
  }
  return {
    initial: event(0), radio, writes,
    press: (key: string) => event(7,key.charCodeAt(0)),
    paste(input: string) { clip.fill(0); clip.write(input); return event(13); },
    copy() { clip.fill(0); event(12); return clip.toString('ascii',0,clip.indexOf(0)); },
  };
}

for (const language of ['rust','go'] as const) {
  test(language + ' reads up to three segments without consuming the inbox or transmitting', async () => {
    const { initial, press, copy, radio, writes } = await load(language);
    assert.deepEqual(initial, {caption:'M / Sim / Inbox', value:'No messages'});
    radio.seq = 1;
    radio.incoming = 'SOS 41.902800 12.496400'.padEnd(48,'!');
    for (const i of [0,1,2,0]) {
      const value = radio.incoming.slice(i*16,i*16+16);
      assert.deepEqual(press('R'), {caption:'M / Sim / RX ' + (i+1) + '/3', value});
      assert.equal(copy(),value);
    }
    radio.seq++;
    radio.incoming = 'hello';
    assert.deepEqual(press('R'), {caption:'M / Sim / RX 1/1', value:'hello'});
    assert.equal(press('C').value,'No messages');
    assert.equal(copy(),'');
    radio.mode = 4;
    assert.equal(press('R').caption,'C / Blocked / Inbox');
    radio.mode = 0;
    assert.equal(press('M').caption,'M / Off / Inbox');
    assert.deepEqual(writes,[]);
  });
  test(language + ' binds review to one network and rejects an unexpected radio change', async () => {
    const { press, paste, radio, writes } = await load(language);
    press('C');
    press('N');
    assert.equal(press('K').caption,'Msg / required');
    paste('Meet at the park');
    assert.deepEqual(paste('!'), {caption:'Msg / max 16', value:'Meet at the park'});
    press('B');
    paste('k');
    press('M');
    press('S');
    assert.equal(press('K').caption,'C / Send? S or Esc');
    assert.equal(paste('a').value,'Meet at the park');
    press('M');
    assert.equal(press('X').caption,'Msg / OK review');
    press('K');
    radio.mode = 2;
    assert.equal(press('S').caption,'Msg / mode changed');
    assert.deepEqual(writes,[]);
    press('K');
    assert.equal(press('S').caption,'C / Queued');
    radio.tx = 2;
    assert.equal(press('S').caption,'C / To radio');
    assert.deepEqual(writes, [...'Meet at the park'].map(c => [3,32,c.charCodeAt(0)]).concat([[3,33,16]]));
  });
  test(language + ' preserves failed drafts, requires fresh review and reports TX separately', async () => {
    const {press, paste, radio, writes} = await load(language);
    press('N');
    paste('Test');
    radio.mode = 0;
    assert.equal(press('K').caption,'Msg / offline');
    radio.mode = 1;
    press('K');
    radio.accepted = -1;
    assert.deepEqual(press('S'), {caption:'Msg / TX busy', value:'Test'});
    press('S');
    assert.equal(writes.length,5);
    press('X');
    radio.tx = 4;
    assert.equal(press('S').caption,'M / TX failed');
    radio.tx = 3;
    assert.equal(press('S').caption,'M / Virtual peer');
    assert.equal(press('N').value,'_');
  });
}
