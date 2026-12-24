// SPDX-License-Identifier: MPL-2.0
package main

import (
	"unicode/utf8"
	"unsafe"
)

const limit = 512

// Keep these byte fields and constants in sync with the C platform ABI.
type coreState struct {
	page, selection, storage byte
	note                     [limit + 1]byte
}

const (
	splash byte = iota
	home
	status
	about
	notes
	settings
	timer
	device
	power
	sleep
)

const menuSize = timer - status + 1

const (
	boot uint32 = iota
	command
	readback
)

const (
	show uint32 = iota + 1
	help
	frame
	reboot
	unknown
	write
	saved
	failure
	textPrev
	textNext
	themePrev
	themeNext
	saverToggle
	sensorsToggle
)

//export tasc_identity
func coreIdentity() uint32 { return 2 }

//export tasc_enabled
func coreEnabled(supported, ready, allowed uint32) uint32 {
	return supported & ready & allowed
}

//export tasc_missing
func coreMissing(enabled, required uint32) uint32 {
	return required &^ enabled
}

//export tasc_power
func corePower(flags, battery uint32) uint32 {
	const (
		manual uint32 = 1 << iota
		blockSensors
		sleeping
		charging
		saving
		sensorsBlocked
	)
	policy := flags & 15
	if flags&(manual|sleeping) != 0 || (battery <= 10 && flags&charging == 0) {
		policy |= saving
	}
	if policy&(blockSensors|saving) != 0 {
		policy |= sensorsBlocked
	}
	return policy
}

// The platform owns non-overlapping state, input and 513-byte draft buffers.
// Only a successful readback replaces the committed note.
//
//export tasc_step
func coreStep(event uint32, state *coreState, input *byte, length uint32, draft *byte) uint32 {
	if state == nil {
		return failure
	}
	switch event {
	case boot:
		// A 516-byte composite literal makes TinyGo call runtime.alloc on
		// Xtensa. Reset the caller's storage in place instead.
		state.page, state.selection, state.storage = home, 0, 0
		clear(state.note[:])
		if length <= limit && (length == 0 || input != nil) {
			data := unsafe.Slice(input, length)
			if valid(data) {
				copy(state.note[:], data)
				state.storage = 1
			}
		}
		return show
	case command:
		if length > uint32(len("note set ")+limit*2) || (length != 0 && input == nil) {
			return failure
		}
		return dispatch(state, unsafe.Slice(input, length), draft)
	case readback:
		if state.storage != 1 || draft == nil || length > limit || (length != 0 && input == nil) {
			state.storage = 0
			return failure
		}
		data := unsafe.Slice(input, length)
		if !valid(data) || !matches(unsafe.Slice(draft, limit+1), data) {
			state.storage = 0
			return failure
		}
		copy(state.note[:], data)
		clear(state.note[len(data):])
		state.page = notes
		return saved
	default:
		return failure
	}
}

func valid(data []byte) bool {
	if len(data) > limit {
		return false
	}
	for len(data) != 0 {
		c, n := utf8.DecodeRune(data)
		if c == utf8.RuneError && n == 1 || c < 32 && c != '\n' || c >= 127 && c <= 159 {
			return false
		}
		data = data[n:]
	}
	return true
}

func matches(note, data []byte) bool {
	if len(data) > limit || note[len(data)] != 0 {
		return false
	}
	for i, b := range data {
		if note[i] != b {
			return false
		}
	}
	return true
}

// Compare the UART bytes in place. Converting the whole line to a string
// would require a temporary copy with some TinyGo optimization settings.
func prefix(data []byte, text string) bool {
	if len(data) < len(text) {
		return false
	}
	for i := 0; i < len(text); i++ {
		if data[i] != text[i] {
			return false
		}
	}
	return true
}

func is(data []byte, text string) bool {
	return len(data) == len(text) && prefix(data, text)
}

func dispatch(state *coreState, line []byte, draft *byte) uint32 {
	switch {
	case is(line, "help"):
		return help
	case is(line, "frame"):
		return frame
	case is(line, "reboot"):
		return reboot
	case state.page == sleep:
		if is(line, "wake") || is(line, "open") || is(line, "back") || is(line, "home") {
			state.page, state.selection = home, settings-status
		}
	case is(line, "notes"):
		state.page = notes
	case is(line, "timer"):
		state.page = timer
	case is(line, "settings"):
		state.page, state.selection = settings, 0
	case is(line, "device"):
		state.page, state.selection = device, 0
	case is(line, "power"):
		state.page, state.selection = power, 0
	case is(line, "sleep") && (state.page == home || state.page == power):
		state.page, state.selection = sleep, 0
	case is(line, "status"):
		state.page = status
	case is(line, "back") && (state.page == device || state.page == power):
		state.page, state.selection = settings, 2+state.page-device
	case is(line, "back"), is(line, "home"):
		if state.page == settings || state.page == device || state.page == power {
			state.selection = settings - status
		} else if state.page == timer {
			state.selection = timer - status
		}
		state.page = home
	case is(line, "splash"):
		state.page = splash
	case prefix(line, "note "), prefix(line, "write "):
		if state.storage != 1 || draft == nil {
			return failure
		}
		return edit(state, line, unsafe.Slice(draft, limit+1))
	case state.page == home && is(line, "up"):
		state.selection = (state.selection + menuSize - 1) % menuSize
	case state.page == home && is(line, "down"):
		state.selection = (state.selection + 1) % menuSize
	case state.page == home && is(line, "open"):
		if state.selection >= menuSize {
			return failure
		}
		state.page = status + state.selection
		if state.page == settings {
			state.selection = 0
		}
	case state.page == settings:
		return settingsCommand(state, line)
	case state.page == device && (is(line, "left") || is(line, "up")):
		state.selection = (state.selection + 4) % 5
	case state.page == device && (is(line, "right") || is(line, "down") || is(line, "open")):
		state.selection = (state.selection + 1) % 5
	case state.page == power:
		return powerCommand(state, line)
	default:
		return unknown
	}
	return show
}

func settingsCommand(state *coreState, line []byte) uint32 {
	switch {
	case is(line, "up"):
		state.selection = (state.selection + 3) % 4
		return show
	case is(line, "down"):
		state.selection = (state.selection + 1) % 4
		return show
	case is(line, "text-prev"):
		state.selection = 0
		return textPrev
	case is(line, "text-next"):
		state.selection = 0
		return textNext
	case is(line, "theme-prev"):
		state.selection = 1
		return themePrev
	case is(line, "theme-next"):
		state.selection = 1
		return themeNext
	case is(line, "left"):
		if state.selection == 0 {
			return textPrev
		}
		if state.selection == 1 {
			return themePrev
		}
		return show
	case is(line, "open"), is(line, "right"):
		switch state.selection {
		case 0:
			return textNext
		case 1:
			return themeNext
		case 2:
			state.page, state.selection = device, 0
		case 3:
			state.page, state.selection = power, 0
		default:
			return unknown
		}
		return show
	default:
		return unknown
	}
}

func powerCommand(state *coreState, line []byte) uint32 {
	switch {
	case is(line, "up"):
		state.selection = (state.selection + 2) % 3
	case is(line, "down"):
		state.selection = (state.selection + 1) % 3
	case is(line, "saver-toggle"):
		state.selection = 0
		return saverToggle
	case is(line, "sensors-toggle"):
		state.selection = 1
		return sensorsToggle
	case is(line, "open"), is(line, "left"), is(line, "right"):
		switch state.selection {
		case 0:
			return saverToggle
		case 1:
			return sensorsToggle
		case 2:
			state.page, state.selection = sleep, 0
		default:
			return unknown
		}
	default:
		return unknown
	}
	return show
}

func edit(state *coreState, line, draft []byte) uint32 {
	// Terminate all edits and discard bytes from any longer previous draft.
	clear(draft)
	var n int
	switch {
	case is(line, "note clear"):
		n = 0
	case prefix(line, "write "):
		text := line[len("write "):]
		if len(text) == 0 || len(text) > limit {
			return failure
		}
		n = copy(draft, text)
	case prefix(line, "note set "):
		hex := line[len("note set "):]
		if len(hex) == 0 || len(hex)%2 != 0 || len(hex) > 2*limit {
			return failure
		}
		for i := 0; i < len(hex); i += 2 {
			hi, lo := digit(hex[i]), digit(hex[i+1])
			if hi > 15 || lo > 15 {
				return failure
			}
			draft[n] = hi<<4 | lo
			n++
		}
	default:
		return failure
	}
	if !valid(draft[:n]) {
		return failure
	}
	if matches(state.note[:], draft[:n]) {
		state.page = notes
		return saved
	}
	return write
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

func main() {}
