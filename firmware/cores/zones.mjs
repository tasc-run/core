// SPDX-License-Identifier: MPL-2.0
// Developer-only generator. Neither the device nor the browser needs ICU.
import { readFileSync, writeFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';

const file = name => new URL(name, import.meta.url);
const centers = readFileSync(file('zones.tsv'), 'utf8').trim().split('\n')
  .filter(line => !line.startsWith('#')).map(line => {
    const [zone, lat, lon] = line.split('\t');
    assert.ok(Number.isInteger(+lat) && Math.abs(+lat) <= 90000000);
    assert.ok(Number.isInteger(+lon) && Math.abs(+lon) <= 180000000);
    return { zone, lat: +lat, lon: +lon };
  }).sort((a, b) => a.lat - b.lat || a.lon - b.lon);

if (!globalThis.Temporal) throw Error('Use Node 26 with Temporal to regenerate zone data.');
const image = Buffer.alloc(65536);
image.writeUInt16LE(centers.length);
let cursor = 2 + centers.length * 18;
const sequences = new Map();
function schedule(zone, year) {
  // Twenty years of minutes fit in 24 bits. Keep the UTC minute precise
  // even where a historical transition happened at one minute past the hour.
  const start = Date.UTC(year, 0), end = Date.UTC(year + 20, 0);
  let sample = Temporal.Instant.fromEpochMilliseconds(start).toZonedDateTimeISO(zone);
  const words = [];
  while (sample && sample.epochMilliseconds < end) {
    const minute = (sample.epochMilliseconds - start) / 60000;
    const quarter = sample.offsetNanoseconds / 900000000000;
    assert.ok(Number.isInteger(minute) && minute >= 0 && minute < 2 ** 24);
    assert.ok(Number.isInteger(quarter) && quarter >= -48 && quarter <= 56);
    words.push(minute * 256 + quarter + 64);
    sample = sample.getTimeZoneTransition('next');
  }
  const key = words.join(',');
  if (!sequences.has(key)) {
    sequences.set(key, cursor);
    cursor = image.writeUInt8(words.length, cursor);
    for (const word of words) cursor = image.writeUInt32LE(word, cursor);
  }
  return sequences.get(key);
}

for (const [i, { zone, lat, lon }] of centers.entries()) {
  const pos = 2 + i * 18;
  image.writeInt32LE(lat, pos);
  image.writeInt32LE(lon, pos + 4);
  for (let block = 0; block < 5; block++) {
    image.writeUInt16LE(schedule(zone, 2000 + 20 * block), pos + 8 + 2 * block);
  }
}
const path = file('tinygo/zones.bin');
const data = image.subarray(0, cursor);
if (process.argv.length === 2) {
  assert.ok(data.equals(readFileSync(path)), 'Time zone data changed. Review the tzdb revision before updating.');
  await checkCores();
} else if (process.argv.length === 3 && process.argv[2] === '--update') {
  writeFileSync(path, data);
} else throw Error('Usage: node firmware/cores/zones.mjs [--update]');
console.log('tzdb', process.versions.tz, centers.length, 'centers,', sequences.size, 'schedules,', data.length, 'bytes');

async function checkCores() {
  const cores = [];
  for (const name of ['rust', 'tinygo']) {
    const bytes = readFileSync(file('../../simulator/wasm/' + name + '.wasm'));
    const { instance } = await WebAssembly.instantiate(bytes, { env: { abort() { throw Error(name + ' stopped'); } } });
    instance.exports._initialize?.();
    cores.push(instance.exports.tasc_zone);
  }
  let samples = 0;
  for (const { zone, lat, lon } of centers) {
    const matches = centers.filter(c => Math.abs(c.lat - lat) <= 250000 && Math.abs(c.lon - lon) <= 250000);
    const minutes = new Set();
    for (let year = 2000; year < 2100; year++) {
      minutes.add(Date.UTC(year, 0) / 60000);
      minutes.add(Date.UTC(year, 6) / 60000);
      if (year % 20 === 19) minutes.add(Date.UTC(year + 1, 0) / 60000 - 1);
    }
    let t = Temporal.Instant.from('2000-01-01T00:00Z').toZonedDateTimeISO(zone);
    while ((t = t.getTimeZoneTransition('next')) && t.epochMilliseconds < Date.UTC(2100, 0)) {
      minutes.add(t.epochMilliseconds / 60000);
      minutes.add(t.epochMilliseconds / 60000 - 1);
    }
    for (const minute of minutes) {
      const instant = Temporal.Instant.fromEpochMilliseconds(minute * 60000);
      const offsets = new Set(matches.map(c => instant.toZonedDateTimeISO(c.zone).offsetNanoseconds / 60000000000));
      const expected = offsets.size === 1 ? offsets.values().next().value : 1440;
      for (const lookup of cores) assert.equal(lookup(lat, lon, minute), expected, zone + ' at UTC minute ' + minute);
      samples++;
    }
  }
  console.log(samples, 'samples matched per Core');
}
