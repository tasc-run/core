# T-Deck Pro · First-board protocol

**Unverified.** No physical unit is available yet. [Core #1](https://github.com/tasc-run/core/issues/1) remains open until a physical run has evidence. Host tests and SVG previews cannot establish device support.

Copy the [blank record](run-template.md) for each board and image. Start with the installed firmware. Keep separate records for a vendor demo, a future Tasc build and any recovery run. Link them by a non-identifying board alias.

## 1. Identify the unit without writing to it

Record the product name, visible PCB revision and fitted options from packaging, markings and existing diagnostics. Note the evidence for each identification. Leave inaccessible markings unknown.

- Check the [LILYGO revision and module guide](https://github.com/Xinyuan-LilyGO/T-Deck-Pro). Distinguish V1.0, V1.1 and MAX, and record the exact markings on the fitted audio or cellular module. Never assume images are interchangeable.
- V1.1 units can use CST328 or CST3530 touch controllers. The I²C address alone cannot distinguish them. Record the controller only if identified by reliable markings or initialization diagnostics. See [LILYGO issue #37](https://github.com/Xinyuan-LilyGO/T-Deck-Pro/issues/37).
- Do not flash a detection image to establish the untouched baseline. If identification is ambiguous, keep the factory observations and stop before choosing a flash target.

## 2. Capture the original behavior

Use the vendor's instructions for the supplied power source and accessories. Record the initial state before changing settings. Keep personal accounts, SIMs and private data out of the test. If the original image has unknown provenance, label it **as received**, without assuming it is factory firmware.

Run the following checks on the installed image and repeat them on each later image where supported. Write down the expected screen or event first.

| Check | Procedure and expected observation |
| --- | --- |
| Boot | Start from power off. Record time to a responsive screen and any resets. Repeat once. Confirm a fresh response to input because an e-paper image can persist. |
| Display | Switch between two known screens and back. Record completion time, missing regions, clipping and residual pixels. Identify full and partial refresh separately if exposed. |
| Keyboard | In a disposable input field or key tester, try a letter, a modifier combination, backspace and navigation. Compare each press and release with the expected event or text. Check for missed or repeated input. |
| Touch and other inputs | Use visible targets near the center and edges. Repeat after idle or wake, recording the wait. Check fitted buttons separately. Record wrong targets or unresponsive inputs. |
| Memory | If diagnostics exist, sample free and minimum free heap after boot and after the same recorded interaction sequence. Separate internal RAM and PSRAM. Record API, units and sample points. |
| Power | With a suitable inline USB meter, record input voltage and current at idle and during the same refresh sequence. Note charging state, radios, sampling rate, duration and instrument limits. USB input includes charging and cannot establish battery life. |

## 3. Gate any later flash on recovery

Do not erase or write until the exact target, supported recovery procedure and matching restore image are confirmed. Save the original observations first. Preserve a permitted backup privately if supported. Check image provenance, file hashes, flash layout, stable power, a data cable and access to the documented recovery controls. Stop if any prerequisite is unresolved.

Record the source URL and immutable revision, toolchain versions, target configuration, exact build and write commands or UI settings, offsets and recovery sequence **before** proceeding. Use the instructions for that exact board and image. A command copied from another variant could overwrite the wrong region. Do not publish device dumps.

When a Tasc target exists, specify its expected boot marker and build ID. Confirm both from the running unit, then repeat the checks above. If boot fails, retain the failure evidence, follow the prepared recovery procedure and verify the restored image against the original baseline. Keep the failed run in the record.

## 4. Report observations

Use **Pass** for an observed match with stated expectations, **Fail** for an observed mismatch and **Unverified** for missing, unsupported or inconclusive checks. Explain each gap. Record measurements without a defined acceptance threshold as observations with an unverified verdict.

Before sharing a log or photo, remove identifiers, MAC addresses, serial numbers, credentials, network names, location data, file paths identifying people and photo metadata. Review the exported copy. Link the sanitized evidence and record in Core #1. Limit conclusions to the specific board and image tested.
