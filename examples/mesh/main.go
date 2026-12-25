// SPDX-License-Identifier: MPL-2.0
package main

import "unsafe"

//go:wasmimport tasc device
func device(service, field, value int32) int32

const (
	inbox = iota
	draft
	review
)

var network int32 = 2
var mode, part int
var reviewed, seq int32
var caption [21]byte
var value [17]byte
var clipboard [32]byte
var empty = [2]byte{'_', 0}

//go:wasmexport tasc_clipboard
func clip() uint32 { return uint32(uintptr(unsafe.Pointer(&clipboard[0]))) }

//go:wasmexport tasc_view
func view(state, field uint32) uint32 {
	switch field {
	case 3:
		if value[0] == 0 {
			return uint32(uintptr(unsafe.Pointer(&empty[0])))
		}
		return uint32(uintptr(unsafe.Pointer(&value[0])))
	case 4:
		return uint32(uintptr(unsafe.Pointer(&caption[0])))
	}
	return 0
}

func length(data []byte) int {
	for i, b := range data {
		if b == 0 {
			return i
		}
	}
	return len(data)
}

func read(field int32) int32 { return device(network, field, 0) }
func label(text string) {
	caption = [21]byte{}
	copy(caption[:], text)
	if network == 3 && caption[1] == ' ' {
		caption[0] = 'C'
	}
}

func show(next bool) {
	mode = inbox
	value = [17]byte{}
	status, id := read(0), read(17)
	if (status != 1 && status != 2) || id <= 0 {
		seq = 0
		switch status {
		case 1:
			label("M / Sim / Inbox")
		case 2:
			label("M / Radio / Inbox")
		case 4:
			label("M / Blocked / Inbox")
		default:
			label("M / Off / Inbox")
		}
		copy(value[:], "No messages")
		return
	}
	var message [48]byte
	size := 0
	for i := range message {
		b := device(network, int32(1+i%16), int32(i/16*16))
		if b < 32 || b > 126 {
			break
		}
		message[i] = byte(b)
		size++
	}
	if size == 0 || read(17) != id {
		seq = 0
		label("M / Refresh RX")
		return
	}
	parts := (size + 15) / 16
	if next && id == seq {
		part = (part + 1) % parts
	} else {
		part = 0
	}
	seq = id
	start := part * 16
	copy(value[:16], message[start:size])
	text := "M / Sim / RX 1/1"
	if status == 2 {
		text = "M / Radio / RX 1/1"
	}
	label(text)
	caption[len(text)-3] = '1' + byte(part)
	caption[len(text)-1] = '0' + byte(parts)
}

func edit(text string) { mode = draft; label(text) }

func paste() {
	n, size := length(value[:]), length(clipboard[:])
	if n+size > 16 {
		label("Msg / max 16")
		return
	}
	for _, b := range clipboard[:size] {
		if b < 32 || b > 126 {
			label("Msg / ASCII")
			return
		}
	}
	copy(value[n:], clipboard[:size])
	label("Msg / OK review")
}

func prepare() {
	n := 0
	for value[n] == ' ' {
		n++
	}
	if value[n] == 0 {
		label("Msg / required")
		return
	}
	reviewed = read(0)
	if reviewed != 1 && reviewed != 2 {
		label("Msg / offline")
		return
	}
	mode = review
	label("M / Send? S or Esc")
}

func send() {
	if read(0) != reviewed {
		edit("Msg / mode changed")
		return
	}
	size := length(value[:])
	for _, b := range value[:size] {
		if device(network, 32, int32(b)) != 1 {
			edit("Msg / TX error")
			return
		}
	}
	switch device(network, 33, int32(size)) {
	case 1:
		mode = inbox
		seq = 0
		label("M / Queued")
	case 0:
		edit("Msg / offline")
	default:
		edit("Msg / TX busy")
	}
}

func key(k byte) {
	switch mode {
	case draft:
		switch k {
		case 'B':
			if n := length(value[:]); n > 0 {
				value[n-1] = 0
			}
			label("Msg / OK review")
		case 'K':
			prepare()
		case 'X':
			show(false)
		}
	case review:
		switch k {
		case 'S':
			send()
		case 'X':
			edit("Msg / OK review")
		}
	case inbox:
		switch k {
		case 'M', 'C':
			network = 2
			if k == 'C' {
				network = 3
			}
			show(false)
		case 'R', 'X':
			show(k == 'R')
		case 'N':
			value = [17]byte{}
			edit("Msg / OK review")
		case 'S':
			value = [17]byte{}
			seq = 0
			switch read(18) {
			case 1:
				label("M / Queued")
			case 2:
				label("M / To radio")
			case 3:
				label("M / Virtual peer")
			case 4:
				label("M / TX failed")
			default:
				label("M / No TX")
			}
		}
	}
}

//go:wasmexport tasc_event
func event(kind, action, state uint32) uint32 {
	switch kind {
	case 0:
		show(false)
	case 7:
		key(byte(action))
	case 12:
		if mode == inbox && seq != 0 {
			copy(clipboard[:], value[:])
		}
	case 13:
		if mode == draft {
			paste()
		}
	}
	return 0
}

func main() {}
