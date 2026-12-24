// SPDX-License-Identifier: MPL-2.0
package main

import "unsafe"

var rows [512]byte
var value [17]byte
var caption [12]byte

//go:wasmexport tasc_data
func data() uint32 { return uint32(uintptr(unsafe.Pointer(&rows[0]))) }

func show(text string) {
	value = [17]byte{}
	copy(value[:], text)
}

func showEntry(position int, add bool) {
	row, ok := ReadSQLiteEntriesRow(&rows, position)
	if !ok {
		show("Empty")
		return
	}
	if add {
		if row.Col_amount < 1<<31-1 {
			row.Col_amount++
		}
		if row.Col_balance < 1<<63-1 {
			row.Col_balance++
		}
		row.Write(&rows, position)
	}
	n := row.Col_balance
	if n < 0 || n >= 10_000_000_000_000_000 {
		show("Out of range")
		return
	}
	var digits [16]byte
	start := len(digits)
	for {
		start--
		digits[start] = '0' + byte(n%10)
		n /= 10
		if n == 0 {
			break
		}
	}
	value = [17]byte{}
	copy(value[:], digits[start:])
}

func fill() {
	base := DBCurrentPage() * 32
	for i := 0; i < 32; i++ {
		sequence := int32(base) + int32(i) + 1
		row := SQLiteEntriesRow{
			Col_sequence: sequence,
			Col_amount:   100 + sequence,
			Col_balance:  10_000_000_000 + int64(sequence)*10,
		}
		row.Write(&rows, i)
	}
	show("Filled 32")
}

//go:wasmexport tasc_event
func event(event, key, state uint32) uint32 {
	switch event {
	case 0:
		showEntry(0, false)
	case 7:
		switch key {
		case '1', '2', '3', '4', '5', '6', '7', '8':
			if DBPage(key - '1') {
				showEntry(0, false)
			} else {
				show("Save first")
			}
		case 'f':
			fill()
		case 'a':
			showEntry(0, true)
		case 'q', 'l':
			var offset uint32
			if key == 'l' {
				offset = 31
			}
			position, ok := QueryPosted(0, offset)
			if !ok {
				show("Query failed")
			} else if position < 0 {
				show("Empty")
			} else {
				showEntry(position, false)
			}
		}
	}
	copy(caption[:], "Page 1 of 8")
	caption[5] = '1' + byte(DBCurrentPage())
	caption[10] = '0' + byte(DBPages)
	return 0
}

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
