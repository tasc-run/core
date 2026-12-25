// SPDX-License-Identifier: MPL-2.0
package main

import "unsafe"

//go:wasmimport tasc device
func device(service, field, value int32) int32

func gps(field int32) int32 { return device(1, field, 0) }

var longitude bool
var caption [21]byte
var value [17]byte

// The caller bounds point before taking its absolute value.
func coordinate(point int32) {
	at := 0
	if point < 0 {
		value[0], at, point = '-', 1, -point
	}
	place := int32(100_000_000)
	for place > 1_000_000 && place > point {
		place /= 10
	}
	for ; place > 0; place /= 10 {
		if place == 100_000 {
			value[at] = '.'
			at++
		}
		value[at] = '0' + byte(point/place)
		point %= place
		at++
	}
}

func display() string {
	switch gps(0) {
	case 0:
		return "GPS off"
	case 1:
		return "Searching"
	case 2:
	case 3:
		return "Stale fix"
	case 4:
		return "GPS blocked"
	default:
		return "Invalid fix"
	}
	source := gps(3)
	if source != 1 && source != 2 {
		return "Invalid fix"
	}
	lat, lng := gps(1), gps(2)
	if lat < -90_000_000 || lat > 90_000_000 || lng < -180_000_000 || lng > 180_000_000 || gps(0) != 2 {
		return "Invalid fix"
	}
	label := "Simulated "
	if source == 2 {
		label = "Receiver "
	}
	at := copy(caption[:], label)
	if longitude {
		copy(caption[at:], "longitude")
		coordinate(lng)
	} else {
		copy(caption[at:], "latitude")
		coordinate(lat)
	}
	return ""
}

//go:wasmexport tasc_event
func event(kind, key, _ uint32) uint32 {
	if kind == 0 || (kind == 7 && key == 'L') {
		longitude = false
	} else if kind == 7 && key == 'O' {
		longitude = true
	}
	caption, value = [21]byte{}, [17]byte{}
	if problem := display(); problem != "" {
		copy(caption[:], "Location")
		copy(value[:], problem)
	}
	return 0
}

//go:wasmexport tasc_view
func view(_, field uint32) uint32 {
	switch field {
	case 3:
		return uint32(uintptr(unsafe.Pointer(&value[0])))
	case 4:
		return uint32(uintptr(unsafe.Pointer(&caption[0])))
	}
	return 0
}

func main() {}
