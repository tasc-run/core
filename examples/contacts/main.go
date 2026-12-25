// SPDX-License-Identifier: MPL-2.0
package main

import (
	"encoding/binary"
	"unsafe"
)

var rows [512]byte
var clipboard [32]byte
var caption [21]byte
var value [17]byte

//go:wasmexport tasc_data
func data() uint32 { return uint32(uintptr(unsafe.Pointer(&rows[0]))) }

//go:wasmexport tasc_clipboard
func clip() uint32 { return uint32(uintptr(unsafe.Pointer(&clipboard[0]))) }

//go:wasmexport tasc_view
func view(state, field uint32) uint32 {
	switch field {
	case 3:
		return uint32(uintptr(unsafe.Pointer(&value[0])))
	case 4:
		return uint32(uintptr(unsafe.Pointer(&caption[0])))
	}
	return 0
}

func main() {}

const (
	browse = iota
	name
	phone
	find
	remove
	searching
)

const (
	perPage     = 16
	capacity    = int(DBPages) * perPage
	missing     = -1
	unavailable = -2
)

type field [16]byte
type person struct {
	name, phone field
}

var mode int
var selected int
var current, draft person
var creating bool
var filter, search field
var pending struct{ next, direction, remaining, resume int }

func (f *field) length() int {
	for i, c := range f {
		if c == 0 {
			return i
		}
	}
	return len(f)
}

// Shift-And uses one bit per query character. Reset at each field so a
// match never crosses from a contact's name into their phone.
type pattern struct {
	mask [128]uint16
	last uint16
}

var matcher pattern

func (p *pattern) prepare(query *field) {
	for i, c := range query {
		if c == 0 {
			break
		}
		bit := uint16(1) << i
		p.last = bit
		if c >= 128 {
			continue
		}
		p.mask[c] |= bit
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') {
			p.mask[c^32] |= bit
		}
	}
}

func (p *pattern) matches(offset int) bool {
	var bits uint16
	for _, c := range rows[offset : offset+16] {
		if c == 0 {
			break
		}
		if c >= 128 {
			bits = 0
			continue
		}
		bits = ((bits << 1) | 1) & p.mask[c]
		if bits&p.last != 0 {
			return true
		}
	}
	return false
}

func show(title, text string) {
	caption = [21]byte{}
	value = [17]byte{}
	copy(caption[:], title)
	copy(value[:], text)
}

func display() {
	mode = browse
	if selected == missing {
		show("No contacts", "New to start")
		return
	}
	show("#00 ", "")
	if filter[0] != 0 {
		caption[0] = '*'
	}
	caption[1] = '0' + byte((selected+1)/10)
	caption[2] = '0' + byte((selected+1)%10)
	copy(caption[4:], current.name[:])
	copy(value[:], current.phone[:])
}

// Never hold references to rows across a page change. The four little-endian
// i64 columns store the bytes of two zero-padded fields, with no text conversion.
func load(page int) bool {
	if DBPage(uint32(page)) {
		return true
	}
	mode = browse
	show("Enable saving", "Try again")
	return false
}

func write(slot int, p person) bool {
	if !load(slot / perPage) {
		return false
	}
	row := SQLitePeopleRow{
		Col_n0: int64(binary.LittleEndian.Uint64(p.name[:8])),
		Col_n1: int64(binary.LittleEndian.Uint64(p.name[8:])),
		Col_p0: int64(binary.LittleEndian.Uint64(p.phone[:8])),
		Col_p1: int64(binary.LittleEndian.Uint64(p.phone[8:])),
	}
	return row.Write(&rows, slot%perPage)
}

func unpack(a, b int64) (f field) {
	binary.LittleEndian.PutUint64(f[:8], uint64(a))
	binary.LittleEndian.PutUint64(f[8:], uint64(b))
	return f
}

// Avoid unpacking empty or unmatched slots. Search at most four occupied
// records per filtered event and never spend more than four page loads.
func scan(slot, direction, remaining int, query *field, free bool) int {
	matcher = pattern{}
	if query[0] != 0 {
		matcher.prepare(query)
	}
	page := int(DBCurrentPage())
	loads, tested := 0, 0
	for remaining > 0 {
		nextPage := slot / perPage
		if tested == 4 || (nextPage != page && loads == 4) {
			pending.next, pending.direction, pending.remaining, pending.resume = slot, direction, remaining, mode
			mode = searching
			show("Searching / OK", "Continue")
			return unavailable
		}
		if nextPage != page {
			if !load(nextPage) {
				return unavailable
			}
			loads++
			page = nextPage
		}
		offset := (slot % perPage) * 32
		if rows[offset] == 0 {
			if free {
				return slot
			}
		} else if !free {
			if matcher.last == 0 || matcher.matches(offset) || matcher.matches(offset+16) {
				return slot
			}
			tested++
		}
		remaining--
		slot = (slot + direction + capacity) % capacity
	}
	return missing
}

func lookup(start, direction, remaining int) {
	query := &filter
	if mode == find {
		query = &search
	}
	slot := scan(start, direction, remaining, query, false)
	if slot == unavailable {
		return
	}
	if slot == missing && mode == find {
		edit("Find / no matches")
		return
	}
	if slot >= 0 {
		row, _ := ReadSQLitePeopleRow(&rows, slot%perPage)
		current = person{unpack(row.Col_n0, row.Col_n1), unpack(row.Col_p0, row.Col_p1)}
	}
	filter, selected = *query, slot
	display()
}

func resume() {
	mode = pending.resume
	lookup(pending.next, pending.direction, pending.remaining)
}

func move(direction int) {
	start := 0
	if selected >= 0 {
		start = (selected + direction + capacity) % capacity
	} else if direction < 0 {
		start = capacity - 1
	}
	lookup(start, direction, capacity)
}

func active() *field {
	switch mode {
	case name:
		return &draft.name
	case phone:
		return &draft.phone
	default:
		return &search
	}
}

func edit(message string) {
	if message == "" {
		switch mode {
		case name:
			message = "Name / OK next"
		case phone:
			message = "Phone / OK save"
		case find:
			message = "Find / OK search"
		}
	}
	show(message, "")
	f := active()
	if f[0] == 0 {
		value[0] = '_'
	} else {
		copy(value[:], f[:])
	}
}

func paste() {
	f := active()
	n := f.length()
	end := 0
	for end < len(clipboard) && clipboard[end] != 0 {
		end++
	}
	if n+end > len(f) {
		switch mode {
		case name:
			edit("Name / max 16")
		case phone:
			edit("Phone / max 16")
		case find:
			edit("Find / max 16")
		}
		return
	}
	for i, c := range clipboard[:end] {
		if c < 32 || c > 126 {
			return
		}
		if mode == phone && (c < '0' || c > '9') && !(n+i == 0 && c == '+') {
			edit("Phone invalid")
			return
		}
	}
	copy(f[n:], clipboard[:end])
	edit("")
}

func trim(f *field) field {
	start, end := 0, f.length()
	for start < end && f[start] == ' ' {
		start++
	}
	for start < end && f[end-1] == ' ' {
		end--
	}
	var result field
	copy(result[:], f[start:end])
	return result
}

func confirm() {
	switch mode {
	case name:
		clean := trim(&draft.name)
		if clean[0] == 0 || (clean[0] == '_' && clean[1] == 0) {
			edit("Name required")
			return
		}
		draft.name = clean
		mode = phone
		edit("")
	case phone:
		if draft.phone[0] == 0 || (draft.phone[0] == '+' && draft.phone[1] == 0) {
			edit("Phone required")
			return
		}
		slot := selected
		if creating {
			slot = scan(0, 1, capacity, &field{}, true)
			if slot == unavailable {
				return
			}
			if slot == missing {
				mode = browse
				show("Directory full", "64 contacts")
				return
			}
		}
		if write(slot, draft) {
			selected, current, filter = slot, draft, field{}
			display()
		}
	case find:
		lookup(0, 1, capacity)
	case searching:
		resume()
	case remove:
		if write(selected, person{}) {
			selected, current, filter = missing, person{}, field{}
			mode = browse
			show("Removed", "Next > or New")
		}
	}
}

func press(key uint32) {
	if key == 'X' {
		filter = field{}
		display()
		return
	}
	if key == 'K' {
		confirm()
		return
	}
	if mode != browse {
		if key == 'B' && mode != remove && mode != searching {
			f := active()
			if n := f.length(); n > 0 {
				f[n-1] = 0
			}
			edit("")
		}
		return
	}
	switch key {
	case '<':
		move(-1)
	case '>':
		move(1)
	case 'N':
		mode, creating, draft = name, true, person{}
		edit("")
	case 'E':
		if selected >= 0 {
			mode, creating, draft = name, false, current
			edit("")
		}
	case 'F':
		mode, search = find, field{}
		edit("")
	case 'D':
		if selected >= 0 {
			mode = remove
			show("Delete? OK / Esc", "")
			copy(value[:], current.name[:])
		}
	}
}

//go:wasmexport tasc_event
func event(event, key, state uint32) uint32 {
	switch event {
	case 0:
		mode, selected, filter = browse, missing, field{}
		move(1)
	case 7:
		press(key)
	case 9:
		if mode == searching {
			resume()
		}
	case 12:
		clipboard = [32]byte{}
		if mode == browse && selected >= 0 {
			copy(clipboard[:], current.phone[:])
		}
	case 13:
		if mode == name || mode == phone || mode == find {
			paste()
		}
	}
	return 0
}
