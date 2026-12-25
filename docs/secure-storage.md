# Tasc Secure Storage

Experimental · Browser simulator and local QEMU only

Try a [protected device](https://sim.tasc.run/core/?secure=1#cartridge-lab) or the [Secure Note sample](https://sim.tasc.run/core/?secure=1&app=secure-note). Use synthetic data. Existing devices and cartridges stay in their original, **unencrypted** profiles. Opening secure mode creates a separate storage area. It does not migrate, erase or protect previous data or downloads.

## Move a cartridge between devices

1. Open a protected device over HTTPS or localhost. Choose **Generate code** and store the 64 hexadecimal digits in a password manager before creating device A. Use an independent random code for each device and for the cartridge. These are recovery keys. A short PIN or a memorable phrase is unsuitable. There is no reset or cloud escrow.
2. Open **Virtual cartridge**. Generate and save the separate cartridge code. Select the data you want to carry, such as **Contacts**, and insert the cartridge. Use a reviewed Contacts package. In QEMU, install it in App Manager on each device first. Select write access for edits.
3. Save a sample contact. Wait for the save confirmation and eject. Export the encrypted `.tascart` for another browser, a different host or the local QEMU monitor. Keep the export and its code separately. The two devices in one simulator share the ejected cartridge.
4. Switch to B. Create or unlock B with **B's device code**. Use **the cartridge code** to import the file if necessary and enter it again to insert. A's device code is unnecessary. Verify the record, edit it and eject. Return to A and check the new version in read-only mode.
5. Eject before switching cores, importing or exporting. Lock the device before leaving. Let pending saves finish before closing the tab. Removing site data deletes the browser copy. If the code is lost, the encrypted copy cannot be recovered through Tasc.

The browser needs Web Crypto, Web Locks and available site storage. A failed write can leave only the last confirmed snapshot. An older or conflicting revision of the same readable cartridge is refused. When switching to another cartridge code, save the encrypted backup first. A valid older copy can still be restored outside the running system. Keep separate backups and avoid editing two offline copies at once.

## What travels

| Storage | Protected contents | Scope |
| --- | --- | --- |
| Device | Notes, settings, app grants and data, local SQLite and Organizer records | Local device and profile. Rust and TinyGo can reopen the same device. |
| Virtual cartridge | The complete media image including its catalog, note, agenda, files and selected Calculator and Contacts databases | A portable encrypted file with its own code. Only selected sources replace local data while inserted. |
| SDK secret slots | Four private binary slots, each up to 123 bytes | Device only in this version. No keys enter a guest. |

Read the [Rust and Go SDK contract](../sdk/secure-storage.md) and [sample app](../examples/secure-note/README.md). Apps that require encryption declare `storage.protected`. Storage protection preserves the normal access, ownership, package review and read-only checks. It does not automatically make arbitrary app data portable.

## Local firmware

From the [workspace](https://github.com/tasc-run/workspace), with the adjacent Core checkout and Docker available, run the following commands. Build once when the images are missing or outdated.

```sh
pnpm firmware:test
pnpm firmware:secure
pnpm firmware:secure-screen
```

Open [the local protected monitor](http://127.0.0.1:4179/). Its files live in `.qemu/secure/`. The regular monitor on port 4178 uses different devices. Keep the service on loopback. The test command uses temporary flash, generated keys and read-only firmware images. It tests both directions between Rust and TinyGo, restart, the SDK update, wrong keys, altered media, private data markers and a return in read-only mode. The browser step in this command runs the simulator's storage and Wasm guest modules under Node. Also test the actual browser UI independently.

The browser and monitor share the same cartridge format. Device flash and browser profiles are different storage formats. Import only the encrypted cartridge. A plain `TASCART` file is refused by the protected importer.

## Security boundary

- Browser profiles and the virtual cartridge driver use Web Crypto. For each save, Core seals the snapshot with a fresh AES-256-GCM key and wraps that key with AES-256-KW. Device A, device B and cartridge snapshots have distinct authenticated contexts. The browser stores ciphertext in a separate namespace. The QEMU driver writes ciphertext to the media file, temporary replacements and import backups.
- ESP-IDF firmware uses volatile PSA keys and AES-256-GCM for private NVS values, SQLite blocks and Organizer records. Record context binds the NVS namespace and field or the partition, offset and index. A new boot receives its device key and fresh host randomness through the trusted local monitor. A 1,024-byte SQLite page uses 1,052 bytes on flash. Each 96 KiB zone holds 93 protected records.
- This protects data **at rest**. Firmware, installed packages, partition layout, some field names, lengths and activity remain visible. While unlocked, the host, browser, local UART and application memory may contain plaintext. An authorized update can read the app's data. Do not expose the monitor, install untrusted code or use real credentials in these experiments.
- This experiment provides no hardware root of trust, secure boot, guaranteed memory erasure, protection from a compromised host or rollback protection against a restored full snapshot. Physical media, hardware key custody and power-loss behavior still require validation on a real device.

Reference standards include [NIST SP 800-38D for GCM](https://csrc.nist.gov/pubs/sp/800/38/d/final) and [NIST SP 800-38F for key wrapping](https://csrc.nist.gov/pubs/sp/800/38/f/final). This implementation has not received an independent security audit.
