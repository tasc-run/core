# Move apps and data between two Tasc devices

This experiment runs in [System Core](https://sim.tasc.run/core/#cartridge-lab) and the [local QEMU monitor](http://127.0.0.1:4178/). Use sample data. The standard cartridge, browser storage and local device images are unencrypted. [Secure Storage](secure-storage.md) offers separate encrypted profiles A–Z and a guest session for portable data.

A and B are separate devices. Switching between Rust and TinyGo changes the Core inside the selected device. Each device keeps its own installed apps, note, agenda, settings and permissions. A uses the original device storage. B starts separately.

For the [encrypted transfer](secure-storage.md#from-the-virtual-slot-to-microsd), choose **Secure Storage** first. Firmware handles the same encrypted file in a QEMU FAT volume and in the experimental [T-Deck Pro microSD driver](../firmware/drivers/cartridge/). Physical behavior remains unverified. Standard plaintext exports cannot be renamed into protected images.

## Try a round trip

1. On Device A, save “Desk” in Notes before inserting anything. In **Virtual cartridge**, keep the three default sources checked and choose **Insert cartridge**.
2. Open Notes and save “On the train”. Open **Tasks** from the cartridge, approve its release, add “Buy a ticket” and choose **No due**. Calendar and Clock are available on the same cartridge. Opening these guests uses no local installation slot.
3. Save edits and choose **Eject**. Reopen Notes to see “Desk”. Local Organizer records and notifications are active again. A portable reminder stays with its agenda.
4. Select **Device B** and switch to the other Core. Insert the same cartridge. Check the note and review the permission request for Tasks. Mark the task done and save a new note.
5. Eject, return to A, insert again and check B’s changes. Eject to return to A’s local data. No network account or sync service participates.

The [profile demo](https://sim.tasc.run/) with Essential and Focus is a separate experiment. It does not open these files.

## Choose a source

| On insertion | Checked | Unchecked |
| --- | --- | --- |
| Use cartridge apps | Run the three reviewed releases from the cartridge | Use the selected device’s local Organizer packages |
| Portable note | Open the note on the cartridge using bundled Notes | Open the local note |
| Portable agenda | Use the cartridge’s 32 shared records for appointments, alarms, timers and tasks | Use the local system agenda |
| Calculator history | Let installed Calculator open its own SQLite history on the cartridge | Use the local history |
| Contacts | Open a dedicated SQLite address book on the cartridge | Use the local address book |
| Read only | Block writes to the selected portable data and files | Permit writes subject to app access and storage availability |

Select at least one source. A read-only agenda offers **Read** at launch. Eject and insert again without **Read only** to allow changes. These choices do not move or merge existing data. The experiment selects one note (512 UTF-8 bytes) and one agenda at a time. It does not combine several calendars in a single view. An app can operate on local data while its executable travels, or the reverse. Only reviewed Organizer releases can access a portable agenda. Access granted for a cartridge app or agenda expires on ejection. The local language, display settings and clock stay on the device. Notes follows its local access policy.

### Keep the app installed

In the simulator, **Organizer packages** changes local availability. For example, remove the local copy of Tasks, run Tasks from the cartridge and then install Tasks on that device. In QEMU, eject first and choose **App Manager → Organizer** to install a reviewed package. You can also use **Choose .tasc file** for a trusted local app. Inserting a cartridge never upgrades or removes an installed package.

To use locally installed Calendar with portable data, clear **Use cartridge apps**, select **Portable agenda** and insert. With a missing local package, eject and install it, or select the cartridge releases. Existing installations are unaffected. Calculator history and Contacts can each be selected independently.

## Take Calculator history to another device

Calculator runs on each device. Select **Calculator history** on insertion to give the installed app its private SQLite database on the cartridge. This works independently of the three Organizer packages, the note and the agenda. A new database starts empty. Existing device history is neither copied nor merged.

1. In [System Core](https://sim.tasc.run/core/#cartridge-lab), select Device A and Rust. With the cartridge ejected, choose **Calculator history**. You can clear the other sources. Choose **Insert cartridge** and open Calculator from the cartridge panel.
2. Enter `6 × 7 =`. The browser saves automatically. Choose **Older** to see 42, then **Eject**. Local Calculator history is active again.
3. Switch to Device B and TinyGo. Insert and open Calculator. Check 42, press **C** and enter `12 + 3 =`. Eject, return to A, insert and open Calculator. Choose **Older** twice to see 15 and 42.
4. To inspect the standalone database, choose **Download SQLite** while mounted. To move the complete cartridge between environments, eject and use **Export**, then **Import**. Keep the latest export and edit only one copy. A SQLite attachment uploaded with **Add SQLite** stays a passive file.

In the [local monitor](http://127.0.0.1:4178/), install **Calculator · Rust v5** on A and **Calculator · Go v6** on B through **App Manager** before insertion. Either package works with either Core. Select **Calculator history**, insert and choose **Open Calculator**. Reading is available immediately. Choose **Enable saving** before entering a calculation to allow portable writes for this insertion. No local permission transfers to the cartridge. **Read only** still permits calculations and browsing. It prevents saving and clearing history.

On a cartridge without Contacts, the first portable Calculator write upgrades the export from `TASCART/1` to `TASCART/2`. In QEMU enabling saving can create an empty database. Older builds cannot read version 2. Keep a version 1 backup before starting. The [database contract](https://github.com/tasc-run/specs/blob/main/decisions/0011-portable-sqlite.md) currently covers Calculator’s ten history rows and one counter. Ledger, the clipboard and live input stay on the device.

Run `pnpm firmware:portable-db` in Workspace after building both images. [The test](../tools/emulator/portable-db.mjs) exercises both Core orders, local isolation, a cold boot on A, read-only media, a browser Wasm write and an independent SQLite integrity check.

## Take Contacts to another device

Use invented records only. Back up your cartridge before the first write. The first Contacts database creates a `TASCART/3` export, including on an existing Calculator cartridge. Older readers reject this version. Choosing **Contacts** opens a separate address book. Local records are never copied over or merged.

1. In [System Core](https://sim.tasc.run/core/#cartridge-lab), select A and Rust. With the cartridge ejected, select **Contacts**. You can clear the other sources. Insert and choose **Open Contacts**.
2. Choose **New**, type `Test17`, confirm, type `+10017` and confirm. Eject. The local book is available again.
3. Switch to B and TinyGo. Select **Contacts**, insert, open and find `Test17`. Edit the name to `Test17B`, confirm both fields and eject.
4. Return to A. Select **Contacts** and **Read only**, insert and find `Test17B`. **Download SQLite** gives you the address book alone. To transfer everything, eject and **Export** the latest `.tascart`.

In [local QEMU](http://127.0.0.1:4178/) install Contacts through **App Manager** on each device before inserting. Try Rust v1 on A and Go v2 on B. Select **Contacts database** and choose **Open Contacts** after insertion. Choose **Enable saving** before creating, editing or deleting a record. Permission applies only to Contacts for this insertion. Calculator needs its own permission. **Read only** allows browsing and searching.

The [SQL3 contract](https://github.com/tasc-run/specs/blob/main/decisions/0012-portable-contacts.md) covers four windows of 16 records in one SQLite file. Both fields are limited to 16 bytes. [Contacts](../examples/contacts/) explains the supported characters. If a save fails, reopen the last confirmed copy and check it before continuing.

Run `pnpm firmware:portable-contacts` on frozen builds. [The test](../tools/emulator/portable-contacts.mjs) fills the directory through the browser guest, frees slot 17, inserts there on A, edits slot 64 and removes slot 16 on B. A cold boot on A verifies the changes in read-only mode. It repeats with the Core order reversed and checks the contents with an independent SQLite reader.

## Move a file between the simulator and QEMU

- In the simulator, insert the cartridge to add a photo, offline map or standalone SQLite file. The file list supports separate downloads. Use a consistent database export with no pending changes in a separate journal or WAL. There is a 1.5 MiB limit per attachment and a 3 MiB limit on the complete encoded cartridge, including packages, data and base64 overhead. A maximum of 32 files is accepted. Browser quotas can be smaller.
- Eject, **Export** the `.tascart` file and keep a backup. In the other environment choose **Import**, select that file, then insert. The local monitor also lets you download the attached bytes. The file area is for transport. There is no map renderer, gallery or facility to execute SQL from an attachment.
- Continue from the most recent export. Earlier revisions and divergent copies at the same revision are refused. Two independent exports cannot be merged. Never edit two copies in parallel. Confirm the latest copy on the destination before discarding the source.
- In the browser, use HTTPS or localhost with Web Locks and available local storage. One tab at a time can insert the cartridge. Closing the tab ends that mount. Reloading does not reconnect it automatically. Clearing site data removes both browser devices and the browser cartridge unless exported.

## Reproduce locally

From [Workspace](https://github.com/tasc-run/workspace), run `pnpm firmware:test` to prepare compatible builds. Run `pnpm firmware:portable` to exercise the two directions with read-only builds and disposable devices. For manual use run `TASC_FROZEN=1 pnpm firmware:screen`. Start the browser simulator separately with `pnpm dev`.

The monitor stores A in `.qemu/screen.bin`, B in `.qemu/screen-b.bin` and the virtual medium in `.qemu/portable.tascart`. The console device `.qemu/terminal.bin` is separate. Stop the monitor before copying device images. An import that replaces a different image keeps a private backup beside it. Do not commit any of these files.

[The automated trace](../tools/emulator/portable.mjs) starts with two independent flash files and no installed Organizer packages. It checks grants, Unicode, ejection, read-only media, local installation, a browser Wasm edit and SQLite attachment integrity. It compares all firmware digests and the internal flash before and after portable-only sessions. [The format and failure model](https://github.com/tasc-run/specs/blob/main/decisions/0010-virtual-cartridges.md) explain what has been tested. Physical media, electrical removal, power loss on hardware, encryption and automatic conflict resolution remain open.
