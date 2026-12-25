// SPDX-License-Identifier: MPL-2.0
import { featureMask } from '../firmware/drivers/device.ts';
import type { Language } from './tsx.ts';

const bit = featureMask(['storage.protected']);

// Keep the existing feature and tasc_data ABI. The guest never receives a
// volume key. The host checks the required feature before restoring app data.
export function storageBindings(manifest: { requires: string[]; optional: string[]; permissions: string[] },
  language: Language, secrets?: unknown) {
  const required = manifest.requires.includes('storage.protected');
  if (secrets !== undefined) {
    if (!required || !manifest.permissions.includes('data.write'))
      throw Error('Secrets require storage.protected and data.write');
    if (!secrets || typeof secrets !== 'object' || Object.keys(secrets).length !== 1 ||
        !('slots' in secrets) || secrets.slots !== 4)
      throw Error('Expected secrets.json with four slots');
  }
  if (!required && !manifest.optional.includes('storage.protected')) return '';
  const status = language === 'rust' ? `
#[link(wasm_import_module = "tasc")]
extern "C" {
    #[link_name = "feature"]
    fn storage_feature(bit: i32) -> i32;
}

#[allow(dead_code)]
pub fn storage_status() -> bool {
    unsafe { storage_feature(${bit}) == 1 }
}
` : `
//go:wasmimport tasc feature
func storageFeature(bit int32) int32

func StorageStatus() bool { return storageFeature(${bit}) == 1 }
`;
  return status + (secrets ? language === 'rust' ? rustSecrets : goSecrets : '');
}

// Each of the four slots holds a marker, a length and up to 123 bytes.
// The single-threaded guest cannot retain references to this region.
const rustSecrets = `
static mut SECRETS: [[u8; 128]; 4] = [[0; 128]; 4];

#[no_mangle]
pub extern "C" fn tasc_data() -> u32 {
    core::ptr::addr_of_mut!(SECRETS) as u32
}

#[allow(dead_code)]
pub fn secret_get(slot: usize, out: &mut [u8]) -> Option<usize> {
    out.fill(0);
    if slot >= 4 || !storage_status() { return None; }
    let row = unsafe { &*core::ptr::addr_of!(SECRETS[slot]) };
    let n = row[4] as usize;
    if &row[..4] != b"TSS1" || n == 0 || n > 123 || n > out.len() { return None; }
    out[..n].copy_from_slice(&row[5..5+n]);
    Some(n)
}

#[allow(dead_code)]
pub fn secret_set(slot: usize, value: &[u8]) -> bool {
    if slot >= 4 || value.is_empty() || value.len() > 123 || !storage_status() { return false; }
    let row = unsafe { &mut *core::ptr::addr_of_mut!(SECRETS[slot]) };
    row.fill(0);
    row[..4].copy_from_slice(b"TSS1");
    row[4] = value.len() as u8;
    row[5..5+value.len()].copy_from_slice(value);
    true
}

#[allow(dead_code)]
pub fn secret_clear(slot: usize) -> bool {
    if slot >= 4 || !storage_status() { return false; }
    unsafe { (*core::ptr::addr_of_mut!(SECRETS[slot])).fill(0); }
    true
}
`;

const goSecrets = `
var secretSlots [4][128]byte

//go:wasmexport tasc_data
func tascData() uint32 { return uint32(uintptr(unsafe.Pointer(&secretSlots[0][0]))) }

//go:noinline
func SecretGet(slot uint32, out []byte) (int, bool) {
    clear(out)
    if slot >= 4 || !StorageStatus() { return 0, false }
    row := &secretSlots[slot]
    n := int(row[4])
    if row[0] != 'T' || row[1] != 'S' || row[2] != 'S' || row[3] != '1' ||
       n == 0 || n > 123 || n > len(out) { return 0, false }
    for i := 0; i < n; i++ { out[i] = row[5+i] }
    return n, true
}

//go:noinline
func SecretSet(slot uint32, value []byte) bool {
    if slot >= 4 || len(value) == 0 || len(value) > 123 || !StorageStatus() { return false }
    row := &secretSlots[slot]
    clear(row[:])
    copy(row[:4], "TSS1")
    row[4] = byte(len(value))
    copy(row[5:], value)
    return true
}

//go:noinline
func SecretClear(slot uint32) bool {
    if slot >= 4 || !StorageStatus() { return false }
    clear(secretSlots[slot][:])
    return true
}
`;
