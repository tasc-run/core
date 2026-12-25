# Offline time zones

In **Settings → Date & time**, choose **GPS auto** for automatic offset selection. Keep the fallback UTC offset set to a useful value for travel. The [clock](calendar.md) can receive UTC even when the location has no match. A manual offset stays fixed through daylight-saving changes.

## Coverage

Both Cores embed the same [table of reference points](../firmware/cores/zones.tsv). The 444 points cover small areas worldwide. The original Rome, Milan, Paris, Berlin, London and Tokyo centers are unchanged. Each point covers an inclusive square of ±0.25 degrees in latitude and longitude. Coverage depends on the coordinates, so the table can miss nearby towns or select the wrong side of a border. In particular, the reference points do not describe national or time-zone boundaries.

The service takes a UTC minute and signed coordinates in millionths of a degree. It returns minutes east of UTC. Outside 2000–2099, outside the coordinate range, outside coverage or where overlapping areas disagree at that instant, it returns the fallback sentinel `1440`. It never chooses a distant city. The selected offset comes from the rules at the requested instant, including when displaying a future appointment.

| Example point | January 2028 | July 2028 |
| --- | --- | --- |
| Rome | UTC+01:00 | UTC+02:00 |
| New York | UTC−05:00 | UTC−04:00 |
| Kathmandu | UTC+05:45 | UTC+05:45 |
| Sydney | UTC+11:00 | UTC+10:00 |
| Chatham Islands | UTC+13:45 | UTC+12:45 |

Hardware Lab currently offers a subset of the reference points. All 444 are accessible to the Core API. The browser and QEMU use synthetic fixes. GNSS accuracy, RTC drift and battery life still require hardware tests.

## Data and rebuild

The first 418 reference points use the public-domain IANA tzdb `zone.tab` distributed with macOS (2026f), with the original Tasc centers retained for five zones. The additional points cover Milan and 25 more cities using existing rules. The name in column one identifies the time zone, and the optional fourth column names an additional center.

The transition data comes from Node.js 26.12.1 with ICU tzdb 2026e. It includes historical changes within the supported century. Future civil-time rules may change. Updating these rules requires rebuilding the Core binaries and firmware. No tzdb files, network access or host time-zone services are required at runtime.

Run from the Core root with Node 26 and the [browser toolchains](../simulator/wasm/README.md#reproduce-the-binaries). Normal builds consume the checked-in table directly.

```sh
# Check the table and both shipped Wasm modules against the generator's tzdb.
node firmware/cores/zones.mjs

# After explicitly reviewing a rules update or reference-point change:
node firmware/cores/zones.mjs --update
node simulator/wasm/build.mjs --update
node firmware/cores/zones.mjs
node --test simulator/wasm/driver.test.ts simulator/core/calendar.test.ts
```

The check samples January and July for each year, both sides of each offset transition and the end of each twenty-year block, including the last supported minute. It also checks conflicts against every overlapping reference point. With the recorded rules this exercises 153,536 samples per Core. Native Rust and Go tests include opposite-season changes, the Apia date-line shift, a switch at 03:31 UTC in Newfoundland, fractional offsets and unknown positions.

## Binary layout

The generated [43,308-byte table](../firmware/cores/tinygo/zones.bin) is linked once per Core as read-only bytes via Rust `include_bytes!` and Go `go:embed`. TinyGo's Xtensa IR build links the embedded symbol in flash. All multibyte values are little-endian.

- A 16-bit count precedes latitude-sorted 18-byte records. Each contains signed 32-bit latitude and longitude and five 16-bit offsets from the start of the table.
- Each offset selects a schedule for a twenty-year block starting in 2000, 2020, 2040, 2060 or 2080. Identical schedules share storage.
- A schedule starts with a one-byte count and an initial entry at minute zero. Each 32-bit entry encodes the UTC minute since the block began in the high 24 bits. The low byte encodes the offset in quarter hours plus 64. A binary search selects the last entry at or before the requested minute.
- The generator rejects unrepresentable offsets, sub-minute transitions and out-of-bounds writes. For the current rules 322 distinct schedules fit in the table.
