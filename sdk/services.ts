// SPDX-License-Identifier: MPL-2.0
import type { Language } from './tsx.ts';

// The service window is separate from application-owned state and SQLite pages.
// Its input is a filtered snapshot. Only the single returned mutation is proposed.
export function serviceBindings(config: unknown, language: Language) {
  const name = config && typeof config === 'object' && 'kind' in config &&
    Object.keys(config).length === 1 ? config.kind : undefined;
  const kind = ['calendar', 'clock', 'tasks'].findIndex(k => k === name) + 1;
  if (!kind) throw Error('Expected services.json with kind calendar, clock or tasks');
  if (language === 'rust') return `
pub const SERVICE_KIND: u8 = ${kind};
#[repr(C)]
#[derive(Clone, Copy)]
pub struct Record {
    pub local: u32,
    pub kind: u8, pub lead: u8, pub flags: u8, pub repeat: u8,
    pub title: [u8; 80], pub reserved: [u8; 8],
}
#[repr(C)]
pub struct ServiceInput {
    pub utc: u32, pub local: u32, pub uptime: u32,
    pub italian: u8, pub hour12: u8, pub day_first: u8, pub sunday_first: u8,
    pub grants: u8, pub result: u8, pub slot: u8, reserved: u8,
    pub text: [u8; 80], pub world: [u32; 5], padding: [u8; 8],
    pub records: [Record; 32],
}
#[repr(C)]
pub struct ServiceOutput {
    pub record: Record, pub slot: u8, pub input: u8, reserved: [u8; 30],
    pub lines: [[u8; 64]; 12],
}
#[repr(C)]
struct Services { input: ServiceInput, output: ServiceOutput }
const _: () = assert!(core::mem::size_of::<ServiceInput>() == 3200 &&
                       core::mem::size_of::<Services>() == 4096);
// All fields contain only integers. The synchronous host releases the window
// before invoking the callback and never retains guest references.
static mut SERVICES: Services = unsafe { core::mem::zeroed() };
#[no_mangle]
pub extern "C" fn tasc_service_kind() -> u32 { SERVICE_KIND as u32 }
#[no_mangle]
pub extern "C" fn tasc_services() -> u32 { core::ptr::addr_of_mut!(SERVICES) as u32 }
#[no_mangle]
pub extern "C" fn tasc_step_service(action: u32) -> u32 {
    let win = unsafe { &mut *core::ptr::addr_of_mut!(SERVICES) };
    win.output = unsafe { core::mem::zeroed() };
    crate::service(action, &win.input, &mut win.output)
}
`;
  return `
const ServiceKind = ${kind}
type Record struct {
    Local uint32
    Kind, Lead, Flags, Repeat byte
    Title [80]byte
    Reserved [8]byte
}
type ServiceInput struct {
    UTC, Local, Uptime uint32
    Italian, Hour12, DayFirst, SundayFirst byte
    Grants, Result, Slot, reserved byte
    Text [80]byte
    World [5]uint32
    padding [8]byte
    Records [32]Record
}
type ServiceOutput struct {
    Record Record
    Slot, Input byte
    reserved [30]byte
    Lines [12][64]byte
}
var services struct { input ServiceInput; output ServiceOutput }
var _ [3200]byte = [unsafe.Sizeof(services.input)]byte{}
var _ [4096]byte = [unsafe.Sizeof(services)]byte{}

//go:wasmexport tasc_service_kind
func tascServiceKind() uint32 { return ServiceKind }

//go:wasmexport tasc_services
func tascServices() uint32 { return uint32(uintptr(unsafe.Pointer(&services))) }

//go:wasmexport tasc_step_service
func tascStepService(action uint32) uint32 {
    services.output = ServiceOutput{}
    return service(action, &services.input, &services.output)
}
`;
}
