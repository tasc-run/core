// SPDX-License-Identifier: MPL-2.0
package main

import "unsafe"

var rows [512]byte
var value [12]byte
var caption [8]byte

//go:wasmexport tasc_data
func data() uint32 { return uint32(uintptr(unsafe.Pointer(&rows[0]))) }

func fill() {
	if _, ok := ReadSQLiteEntriesRow(&rows, 0); ok && !DBPage(DBCurrentPage()+1) {
		return
	}
	base := DBCurrentPage() * 32
	for i := 0; i < 32; i++ {
		n := int32(base) + int32(i) + 1
		row := SQLiteEntriesRow{
			Col_sequence: n,
			Col_amount:   100 + n,
			Col_balance:  10_000_000_000 + int64(n)*10,
		}
		row.Write(&rows, i)
	}
}

//go:wasmexport tasc_event
func event(event, key, state uint32) uint32 {
	if event != 7 {
		key = 0
	}
	switch key {
	case '1':
		DBPage(0)
	case '2':
		DBPage(32)
	case '3':
		DBPage(DBPages - 1)
	case 'f':
		fill()
	}
	page := byte(DBCurrentPage()) + 1
	copy(caption[:], "Page 00")
	caption[5], caption[6] = '0'+page/10, '0'+page%10
	var offset uint32
	if key == 'l' {
		offset = 31
	}
	value[0] = 0
	i, ok := QueryPosted(0, offset)
	if !ok || i < 0 {
		return 0
	}
	row, ok := ReadSQLiteEntriesRow(&rows, i)
	if !ok {
		return 0
	}
	if key == 'a' {
		if row.Col_amount < 1<<31-1 {
			row.Col_amount++
		}
		if row.Col_balance < 1<<63-1 {
			row.Col_balance++
		}
		row.Write(&rows, i)
	}
	n := uint64(row.Col_balance)
	for j := 10; j >= 0; j-- {
		value[j] = '0' + byte(n%10)
		n /= 10
	}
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
