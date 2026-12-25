// SPDX-License-Identifier: MPL-2.0
package main

import (
	"encoding/binary"
	"unsafe"
)

const (
	browse = iota
	newItem
	edit
	remove
	reset
)

var rows [512]byte
var clipboard [32]byte
var caption [21]byte
var value [17]byte
var empty = [2]byte{'_', 0}
var mode, selected, count, checked int

//go:wasmexport tasc_data
func data() uint32 { return uint32(uintptr(unsafe.Pointer(&rows[0]))) }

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

func digits(start, n int) {
	caption[start] = '0' + byte(n/10)
	caption[start+1] = '0' + byte(n%10)
}

func label(text string) {
	caption = [21]byte{}
	copy(caption[:], text)
}

// The SDK window stores 16 name bytes and one flag per item. Bulk
// operations stay inside the firmware's event budget by touching only
// the relevant bytes. All names start with a nonzero ASCII character.
const stride = 17
const flag = stride - 1

func load() {
	selected, count, checked = 0, 0, 0
	for count < 16 && rows[count*stride] != 0 {
		checked += int(rows[count*stride+flag])
		count++
	}
	show()
}

func show() {
	mode = browse
	value = [17]byte{}
	if count == 0 {
		label("Empty list / New")
		value[0] = '_'
		return
	}
	row, _ := ReadSQLiteItemsRow(&rows, selected)
	binary.LittleEndian.PutUint64(value[:8], uint64(row.Col_n0))
	binary.LittleEndian.PutUint64(value[8:16], uint64(row.Col_n1))
	label("00 [ ] 00/00 packed")
	digits(0, selected+1)
	if row.Col_packed != 0 {
		caption[4] = 'x'
	}
	digits(7, checked)
	digits(10, count)
}

func editing() bool { return mode == newItem || mode == edit }

func paste() {
	n, size := length(value[:]), length(clipboard[:])
	if n+size > 16 {
		label("Item / max 16")
		return
	}
	for _, b := range clipboard[:size] {
		if b < 32 || b > 126 {
			label("Item / ASCII")
			return
		}
	}
	copy(value[n:], clipboard[:size])
	label("Item / OK save")
}

func save() {
	first, end := 0, length(value[:])
	for first < end && value[first] == ' ' {
		first++
	}
	if first == end {
		label("Item / required")
		return
	}
	for value[end-1] == ' ' {
		end--
	}
	var name [16]byte
	copy(name[:], value[first:end])
	var row SQLiteItemsRow
	if mode == newItem {
		selected = count
		count++
	} else {
		row, _ = ReadSQLiteItemsRow(&rows, selected)
	}
	row.Col_n0 = int64(binary.LittleEndian.Uint64(name[:8]))
	row.Col_n1 = int64(binary.LittleEndian.Uint64(name[8:]))
	row.Write(&rows, selected)
	show()
}

func confirm() {
	if mode == remove {
		start := selected * stride
		checked -= int(rows[start+flag])
		copy(rows[start:count*stride], rows[start+stride:count*stride])
		count--
		var blank SQLiteItemsRow
		blank.Write(&rows, count)
		if selected >= count && selected > 0 {
			selected--
		}
	} else {
		for i := 0; i < count; i++ {
			rows[i*stride+flag] = 0
		}
		checked = 0
	}
	show()
}

func key(k byte) {
	if k == 'X' {
		show()
		return
	}
	if editing() {
		switch k {
		case 'B':
			if n := length(value[:]); n > 0 {
				value[n-1] = 0
			}
			label("Item / OK save")
		case 'K':
			save()
		}
		return
	}
	if mode != browse {
		if k == 'K' {
			confirm()
		}
		return
	}
	if k == 'N' {
		if count == 16 {
			label("List full / 16")
			return
		}
		mode = newItem
		value = [17]byte{}
		label("Item / OK save")
		return
	}
	if count == 0 {
		return
	}
	switch k {
	case 'E':
		mode = edit
		label("Item / OK save")
		return
	case 'D':
		mode = remove
		label("Delete? OK / Esc")
		return
	case 'R':
		mode = reset
		label("Uncheck all? OK/Esc")
		return
	case '<':
		selected = (selected + count - 1) % count
	case '>':
		selected = (selected + 1) % count
	case 'T':
		row, _ := ReadSQLiteItemsRow(&rows, selected)
		row.Col_packed ^= 1
		if row.Col_packed == 1 {
			checked++
		} else {
			checked--
		}
		row.Write(&rows, selected)
	}
	show()
}

//go:wasmexport tasc_event
func event(kind, action, state uint32) uint32 {
	switch kind {
	case 0:
		load()
	case 7:
		key(byte(action))
	case 12:
		if mode == browse && count != 0 {
			copy(clipboard[:], value[:])
		}
	case 13:
		if editing() {
			paste()
		}
	}
	return 0
}

func main() {}
