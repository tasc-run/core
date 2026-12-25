# T-Deck Pro · Physical run record

**Blank template.** Copy once per board and image using the [first-board protocol](t-deck-pro.md). Leave untested checks unverified and explain why.

## Unit and conditions

| Field | Observation |
| --- | --- |
| Run ID, UTC date and board alias | |
| Related baseline or recovery run | |
| Product, PCB revision and identification evidence | |
| Audio or cellular option, touch controller and evidence | |
| Other fitted inputs, radio variant and accessories | |
| Power source, charging state, radio state and environment | |
| Image origin (as received, factory, vendor demo, Tasc or recovery) | |
| Firmware version, expected boot marker and build ID | |
| Host OS, diagnostics, serial settings and instruments | |

## Before any write

For an untouched run, record that no write was attempted. Leave the flash decision unverified until all prerequisites are checked.

| Field | Details |
| --- | --- |
| Exact board target and vendor instructions URL | |
| Source URL, commit, configuration and toolchain versions | |
| Build command or prebuilt artifact URL and SHA-256 | |
| Backup availability and verified restore image source and SHA-256 | |
| Recovery controls, steps and expected restored state | |
| Stable power, data cable and recovery access checked | |
| Flash decision and rationale | Unverified |
| Commands or UI settings, partition layout, offsets and verification | |
| Actual write and recovery actions, if any | |

## Results

Use Pass, Fail or Unverified. Add rows for separate inputs and repeated runs. Include units, timing and evidence references.

| Check | Expected | Observed or reason untested | Verdict | Evidence |
| --- | --- | --- | --- | --- |
| Cold boot and repeat boot | | | Unverified | |
| Display refresh and return | | | Unverified | |
| Keyboard sequence | | | Unverified | |
| Touch before and after idle | | | Unverified | |
| Other fitted inputs | | | Unverified | |
| Internal heap and PSRAM | | | Unverified | |
| Idle and refresh power | | | Unverified | |
| Recovery and baseline comparison | | | Unverified | |
| Private USB console after reset | Fresh challenge, correct mode, no keys logged | | Unverified | |
| GNSS startup and UTC pairing | Searching, fresh, paired, manual override | | Unverified | |
| Loss of fix, sensor denial, lost USB | No fresh position, host disconnect stops receiver within 60 s of last poll | | Unverified | |
| Radio status and SD remount | Single status read, no RF, fixture intact | | Unverified | |
| External companion | Controlled text only, separate peer observation | | Unverified | |

Record the receiver type, baud rate, time to first fix and rail current. Omit coordinates, raw NMEA, device keys and personal messages.

- Interaction sequence, repetitions and idle interval
- Memory API, sample points, free and minimum free bytes by region
- Meter, sampling rate, interval, input voltage, average and observed peak current
- Failures, reproduction steps and limitations
- Sanitized log or photo links and redaction review
- Conclusion for this board and image only
