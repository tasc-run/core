// SPDX-License-Identifier: MPL-2.0
package main

import (
	"unicode/utf8"
	"unsafe"
)

var data [512]byte

//go:wasmimport tasc note_write
func noteWrite(ptr uint32, length int32) int32

//go:wasmimport tasc note_read
func noteRead(ptr uint32, capacity int32) int32

//go:wasmexport buffer
func buffer() uint32 {
	return uint32(uintptr(unsafe.Pointer(&data[0])))
}

//go:wasmexport save
func save(length int32) int32 {
	if length < 0 || length > int32(len(data)) {
		return -1
	}
	text := data[:length]
	for len(text) > 0 {
		c, n := utf8.DecodeRune(text)
		if c == utf8.RuneError && n == 1 || c < 32 && c != '\n' || c >= 127 && c <= 159 {
			return -1
		}
		text = text[n:]
	}
	n := noteWrite(buffer(), length)
	if n != length {
		return -1
	}
	return n
}

//go:wasmexport load
func load() int32 {
	n := noteRead(buffer(), int32(len(data)))
	if n < 0 || n > int32(len(data)) {
		return -1
	}
	return n
}

func main() {}
