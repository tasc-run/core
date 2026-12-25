# Tasc Secure Storage for Rust and Go

Experimental. Use synthetic values. Core chooses the unlocked volume, enforces package requirements and stores the private bytes. An app still sees its own values in memory while running. The app receives no volume key or device passcode.

## Require protection

Add `storage.protected` to `requires` in a [v1 event app manifest](../examples/secure-note/app.json). Keep `display`, `storage` and the existing read and write permissions.

```json
{
  "permissions": ["data.read", "data.write"],
  "requires": ["display", "storage", "storage.protected"]
}
```

This fragment is sufficient for a [SQLite app](README.md#private-sqlite-table) using an already approved data source. Continue to call `ui::db_page(1)` or `DBPage(1)` for the second page. The requirement does not grant access to another app's database or put an app on the cartridge allowlist.

The driver reports `storage.protected` at bit 19 (`0x80000`). The existing `tasc.feature` import checks the current service mask. Core refuses a required feature when the active provider cannot offer it. This includes the in-memory SDK preview. Existing v1 packages retain their original masks. In firmware the command `feature storage.protected` reports the status.

An app that only needs to display the status can list the feature in `optional` instead. For either declaration the SDK generates these helpers.

| Rust | Go | Meaning |
| --- | --- | --- |
| `ui::storage_status() -> bool` | `StorageStatus() bool` | The trusted host currently advertises protected storage. |

An optional requirement allows execution on a plaintext profile. Do not make protection optional for personal data. A true result says nothing about write consent, whether the latest change reached durable storage, or whether the app or host is trustworthy.

## Store a small private value

For a dedicated private record, add a file named [secrets.json](../examples/secure-note/secrets.json) with `{ "slots": 4 }`. This requires `storage.protected` and `data.write`. The generated code reserves the 512-byte `tasc_data()` window for four binary values, indexed 0–3. Each value may contain 1–123 bytes, including zeros. Do not export another `tasc_data()` or pair this layout with `sqlite.json` or `services.json`. Use a stable slot assignment across revisions.

| Rust | Go |
| --- | --- |
| `ui::secret_set(slot: usize, value: &[u8]) -> bool` | `SecretSet(slot uint32, value []byte) bool` |
| `ui::secret_get(slot: usize, out: &mut [u8]) -> Option<usize>` | `SecretGet(slot uint32, out []byte) (int, bool)` |
| `ui::secret_clear(slot: usize) -> bool` | `SecretClear(slot uint32) bool` |

A successful set or clear stages the change for the normal private checkpoint. Enable saving after each install or update. When saving is disabled, staged changes may still be visible to the running app. Verify persistence by closing and reopening. Get clears the output first and refuses a missing or malformed slot, insufficient output space or an unavailable service. Clearing a slot replaces its 128 bytes with zeros on the next confirmed save. Historical encrypted backups can still contain the prior value.

The [Rust](../examples/secure-note/main.rs) and [Go](../examples/secure-note/main.go) demos exercise the same slots. No real credential belongs in app source, a manifest, test output, screenshots or a package. Only install reviewed updates. Firmware refuses an update that drops the protected storage requirement. An approved update with the same app ID that keeps this requirement can read earlier private data. The package digest alone does not establish a publisher identity.

## Reproduce

From the Core checkout, use the [SDK toolchains](README.md#start-a-project).

```sh
sdk/tasc build examples/secure-note --language rust --output examples/secure-note/build/secure-note.tasc
sdk/tasc build examples/secure-note --language go --revision 2 --output examples/secure-note/build/secure-note-go.tasc
node --test sdk/storage.test.ts
```

The tests load both checked-in releases, verify feature negotiation and pass a private record between them in memory. They check the app ABI and ownership of the window. Encryption and persistence must also be tested in each actual storage provider.

On a protected QEMU device install the Rust package, enable saving and press **Set**. The app generates a synthetic 123-byte sequence at runtime. **Staged** confirms the in-memory operation. Restart, open the app and press **Get**. Expect **Present**. Update to the Go package and press **Get** again. Re-enable saving, press **Del**, restart and check **Empty**. A device without protected storage must refuse installation.
