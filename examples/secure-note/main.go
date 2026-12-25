// SPDX-License-Identifier: MPL-2.0
package main

import "unsafe"

const (
	empty = iota
	staged
	present
	failed
)

var value [123]byte

//go:wasmexport tasc_event
func event(kind, key, state uint32) uint32 {
	if !StorageStatus() {
		return failed
	}
	if kind != 0 && kind != 7 {
		return state
	}
	switch key {
	case 'S':
		for i := range value {
			value[i] = byte(key + 17*uint32(i))
		}
		if SecretSet(3, value[:]) {
			return staged
		}
	case 'C':
		if SecretClear(3) {
			return empty
		}
	default:
		n, ok := SecretGet(3, value[:])
		if !ok {
			return empty
		}
		if n != len(value) {
			return failed
		}
		// Check a small sample at each boundary, keeping the UI event bounded.
		if value[0] != 83 || value[61] != 96 || value[122] != 109 {
			return failed
		}
		return present
	}
	return failed
}

var labels = [...]string{"Empty\x00", "Staged\x00", "Present\x00", "Failed\x00"}

//go:wasmexport tasc_view
func view(state, field uint32) uint32 {
	var label string
	switch field {
	case 3:
		label = labels[min(state, failed)]
	case 4:
		label = "Unavailable\x00"
		if StorageStatus() {
			label = "Protected\x00"
		}
	default:
		return 0
	}
	return uint32(uintptr(unsafe.Pointer(unsafe.StringData(label))))
}

func main() {}
