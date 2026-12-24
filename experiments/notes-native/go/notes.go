// SPDX-License-Identifier: MPL-2.0
package main

import (
	"unicode/utf8"
	"unsafe"
)

const limit = 512

//export notes_valid
func notesValid(text *byte, length uint32) int32 {
	if length > limit || (text == nil && length != 0) {
		return 0
	}
	data := unsafe.Slice(text, length)
	for len(data) != 0 {
		c, n := utf8.DecodeRune(data)
		if c == utf8.RuneError && n == 1 || c < 32 && c != '\n' || c >= 127 && c <= 159 {
			return 0
		}
		data = data[n:]
	}
	return 1
}

func digit(c byte) byte {
	switch {
	case c >= '0' && c <= '9':
		return c - '0'
	case c >= 'a' && c <= 'f':
		return c - 'a' + 10
	case c >= 'A' && c <= 'F':
		return c - 'A' + 10
	default:
		return 255
	}
}

//export notes_decode
func notesDecode(hex *byte, length uint32, out *byte) int32 {
	if hex == nil || out == nil || length == 0 || length&1 != 0 || length > limit*2 {
		return 0
	}
	data := unsafe.Slice(hex, length)
	dst := unsafe.Slice(out, limit+1)
	for i := 0; i < len(data); i += 2 {
		hi, lo := digit(data[i]), digit(data[i+1])
		if hi > 15 || lo > 15 || hi == 0 && lo == 0 {
			return 0
		}
		dst[i/2] = hi<<4 | lo
	}
	dst[length/2] = 0
	return 1
}

func main() {}
