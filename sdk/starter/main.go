// SPDX-License-Identifier: MPL-2.0
package main

import "unsafe"

//go:wasmexport tasc_event
func event(kind, key, state uint32) uint32 {
	count := min(state, 999)
	if kind == 7 {
		switch key {
		case '+':
			return min(count+1, 999)
		case '-':
			return max(count, 1) - 1
		case 'C':
			return 0
		}
	}
	return count
}

var digits [4]byte
var caption = [...]byte{'C', 'o', 'u', 'n', 't', 0}

//go:wasmexport tasc_view
func view(state, field uint32) uint32 {
	switch field {
	case 3:
		for i, divisor := range [...]uint32{100, 10, 1} {
			digits[i] = '0' + byte(state/divisor%10)
		}
		return uint32(uintptr(unsafe.Pointer(&digits[0])))
	case 4:
		return uint32(uintptr(unsafe.Pointer(&caption[0])))
	}
	return 0
}

func main() {}
