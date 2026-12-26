// SPDX-License-Identifier: MPL-2.0
// Standard Go only. TinyGo exports the same names directly from core.go.
package main

import "C"
import "unsafe"

//export tasc_identity
func tasc_identity() uint32 { return coreIdentity() }

//export tasc_enabled
func tasc_enabled(supported, ready, allowed uint32) uint32 {
	return coreEnabled(supported, ready, allowed)
}

//export tasc_missing
func tasc_missing(enabled, required uint32) uint32 {
	return coreMissing(enabled, required)
}

//export tasc_power
func tasc_power(flags, battery uint32) uint32 { return corePower(flags, battery) }

//export tasc_find
func tasc_find(state, event, phone uint32) uint32 { return coreFind(state, event, phone) }

//export tasc_find_route
func tasc_find_route(flags, age, hops uint32) uint32 { return coreFindRoute(flags, age, hops) }

//export tasc_step
func tasc_step(event uint32, state unsafe.Pointer, input *byte, length uint32, draft *byte) uint32 {
	return coreStep(event, (*coreState)(state), input, length, draft)
}

//export tasc_minute
func tasc_minute(stamp *byte) uint32 { return coreMinute(stamp) }

//export tasc_stamp
func tasc_stamp(utc uint32, out *byte) uint32 { return coreStamp(utc, out) }

//export tasc_zone
func tasc_zone(lat, lon int32, utc uint32) int32 { return coreZone(lat, lon, utc) }

//export tasc_agenda
func tasc_agenda(op uint32, records *byte, slot uint32, entry *byte, now uint32) uint32 {
	return coreAgenda(op, records, slot, entry, now)
}
