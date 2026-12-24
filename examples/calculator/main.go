// SPDX-License-Identifier: MPL-2.0
package main

import "unsafe"

const (
	scale int64 = 1_000_000
	limit int64 = 100_000_000*scale - 1
)

func abs(x int64) int64 {
	if x < 0 {
		return -x
	}
	return x
}

// Split the product at the divisor to keep every intermediate within i64.
func product(a, b, divisor int64) int64 {
	x, y := abs(a), abs(b)
	high, low := x/divisor, x%divisor
	if high != 0 && y > limit/high {
		return limit + 1
	}
	n := high*y + low*(y/divisor) + (low*(y%divisor)+divisor/2)/divisor
	if (a < 0) != (b < 0) {
		return -n
	}
	return n
}

func quotient(a, b int64) int64 {
	x, y := abs(a), abs(b)
	n, r := x/y, x%y
	if n > limit/scale {
		return limit + 1
	}
	for i := 0; i < 6; i++ {
		r *= 10
		n = n*10 + r/y
		r %= y
	}
	if 2*r >= y {
		n++
	}
	if (a < 0) != (b < 0) {
		return -n
	}
	return n
}

const (
	editing = iota
	waiting
	result
	failed
)

type calculator struct {
	left int64
	op   byte
	mode byte
	// Keep trailing fractional zeros and the decimal point while editing.
	value   [17]byte
	caption [21]byte
}

func (c *calculator) clear() {
	*c = calculator{}
	c.value[0] = '0'
}

func (c *calculator) length() int {
	for i, b := range c.value {
		if b == 0 {
			return i
		}
	}
	return 16
}

func (c *calculator) number() int64 {
	number, factor, fraction := int64(0), scale, false
	for _, b := range c.value {
		if b == 0 {
			break
		}
		switch b {
		case '.':
			fraction = true
		case '-':
		default:
			number = number*10 + int64(b-'0')
			if fraction {
				factor /= 10
			}
		}
	}
	if c.value[0] == '-' {
		return -number * factor
	}
	return number * factor
}

func (c *calculator) display(n int64) {
	c.value = [17]byte{}
	pos := 0
	if n < 0 {
		c.value[0] = '-'
		pos++
		n = -n
	}
	power := scale
	for power*10 <= n {
		power *= 10
	}
	for {
		c.value[pos] = '0' + byte(n/power%10)
		pos++
		if power <= scale && n%power == 0 {
			break
		}
		if power == scale {
			c.value[pos] = '.'
			pos++
		}
		power /= 10
	}
}

func (c *calculator) fail(reason string) {
	c.clear()
	c.mode = failed
	copy(c.value[:], "Error")
	copy(c.caption[:], reason)
}

func (c *calculator) enter(key byte) {
	if c.mode != editing {
		c.display(0)
		c.mode = editing
		if c.op == 0 {
			c.caption = [21]byte{}
		}
	}
	n, start, dot := c.length(), 0, -1
	if c.value[0] == '-' {
		start = 1
	}
	for i, b := range c.value {
		if b == '.' {
			dot = i
			break
		}
	}
	if dot >= 0 {
		if key == '.' || n-dot > 6 {
			return
		}
	} else if key != '.' {
		if c.value[start] == '0' {
			c.value[start] = key
			return
		}
		if n-start == 8 {
			c.fail("Out of range")
			return
		}
	}
	c.value[n] = key
}

func (c *calculator) press(key byte) {
	if key == 'C' || c.mode == failed {
		c.clear()
		if !(key >= '0' && key <= '9' || key == '.' || key == '~') {
			return
		}
	}
	switch key {
	case '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.':
		c.enter(key)
	case 'B', '~':
		if c.mode == waiting {
			if key == 'B' {
				c.op = 0
				c.mode = result
				c.caption = [21]byte{}
				return
			}
			c.display(0)
		}
		c.mode = editing
		if c.op == 0 {
			c.caption = [21]byte{}
		}
		n := c.length()
		if key == 'B' {
			c.value[n-1] = 0
			if n == 1 || n == 2 && c.value[0] == '-' {
				c.display(0)
			}
		} else if c.value[0] == '-' {
			copy(c.value[:], c.value[1:n+1])
		} else {
			copy(c.value[1:], c.value[:n])
			c.value[0] = '-'
		}
	case '%':
		x := c.number()
		var n int64
		if c.op == '+' || c.op == '-' {
			n = product(c.left, x, scale*100)
		} else {
			n = quotient(x, 100*scale)
		}
		if abs(n) > limit {
			c.fail("Out of range")
			return
		}
		if c.op == 0 {
			record('%', x, 0, n)
		}
		c.display(n)
		c.mode = result
	case '+', '-', '*', '/', '=':
		rhs := c.number()
		n := c.left
		if c.mode != waiting || key == '=' {
			switch c.op {
			case '+':
				n += rhs
			case '-':
				n -= rhs
			case '*':
				n = product(n, rhs, scale)
			case '/':
				if rhs == 0 {
					c.fail("Division by zero")
					return
				}
				n = quotient(n, rhs)
			default:
				n = rhs
			}
		}
		if abs(n) > limit {
			c.fail("Out of range")
			return
		}
		if c.op != 0 && (c.mode != waiting || key == '=') {
			record(c.op, c.left, rhs, n)
		}
		c.caption = [21]byte{}
		c.display(n)
		if key == '=' {
			c.mode = result
			c.op = 0
			copy(c.caption[:], "Result")
		} else {
			c.left = n
			c.op = key
			c.mode = waiting
			count := c.length()
			copy(c.caption[:], c.value[:count])
			c.caption[count] = ' '
			c.caption[count+1] = key
		}
	}
}

// Ten newest-first records. Each holds an operator and three signed
// little-endian millionths. A zero operator marks unused space.
var history [512]byte
var clipboard [32]byte
var app, preview calculator
var cursor int
var historyError bool

func record(op byte, left, right, value int64) {
	SQLiteHistoryRow{Col_operator: op, Col_lhs: left, Col_rhs: right, Col_result: value}.Prepend(&history)
	stats, _ := ReadSQLiteStatsRow(&history, 0)
	if stats.Col_completed < 1<<31-1 {
		stats.Col_completed++
	}
	stats.Write(&history, 0)
}

func readRecord(index int) bool {
	position, ok := QueryOperations(0, uint32(index-1))
	if !ok {
		historyError = true
		return false
	}
	if position < 0 {
		return false
	}
	row, ok := ReadSQLiteHistoryRow(&history, position)
	op := row.Col_operator
	if !ok {
		historyError = true
		return false
	}
	if op != '+' && op != '-' && op != '*' && op != '/' && op != '%' {
		return false
	}
	for _, n := range [3]int64{row.Col_lhs, row.Col_rhs, row.Col_result} {
		if n < -limit || n > limit {
			return false
		}
	}
	preview.clear()
	preview.display(row.Col_lhs)
	left := preview.length()
	copy(preview.caption[:], preview.value[:left])
	if op == '%' {
		preview.caption[left] = op
	} else {
		preview.display(row.Col_rhs)
		right := preview.length()
		// The caption is 20 columns. Signal shortened operands and always
		// render the complete result in the main field.
		if left+right > 17 {
			if left > 8 {
				left = 8
				preview.caption[7] = '>'
				clear(preview.caption[left:])
			}
			if right > 9 {
				right = 9
				preview.value[8] = '>'
			}
		}
		preview.caption[left], preview.caption[left+1], preview.caption[left+2] = ' ', op, ' '
		copy(preview.caption[left+3:], preview.value[:right])
	}
	preview.display(row.Col_result)
	return true
}

// Parse the entire clipboard before mutating a pending calculation.
func decimal() (int64, bool) {
	var value int64
	factor, dot, digits := scale, false, 0
	for i, b := range clipboard {
		switch {
		case b == 0:
			for _, tail := range clipboard[i:] {
				if tail != 0 {
					return 0, false
				}
			}
			if clipboard[0] == '-' {
				value = -value
			}
			return value * factor, digits != 0
		case i == 0 && (b == '+' || b == '-'):
		case !dot && (b == '.' || b == ','):
			dot = true
		case b >= '0' && b <= '9':
			if dot {
				factor /= 10
				if factor == 0 {
					return 0, false
				}
			} else if digits == 8 {
				return 0, false
			}
			value = value*10 + int64(b-'0')
			digits++
		default:
			return 0, false
		}
	}
	return 0, false
}

func visible() *calculator {
	if cursor == 0 {
		return &app
	}
	return &preview
}

func replace(value int64) {
	cursor = 0
	if app.op == 0 {
		app.clear()
	}
	app.display(value)
	app.mode = editing
}

//go:wasmexport tasc_data
func data() uint32 { return uint32(uintptr(unsafe.Pointer(&history[0]))) }

//go:wasmexport tasc_clipboard
func clip() uint32 { return uint32(uintptr(unsafe.Pointer(&clipboard[0]))) }

//go:wasmexport tasc_event
func event(event, key, state uint32) uint32 {
	historyError = false
	switch event {
	case 0:
		cursor = 0
		app.clear()
	case 7:
		if key <= 127 {
			cursor = 0
			app.press(byte(key))
		}
	case 8, 9:
		index := cursor + 1
		if event == 9 {
			index = cursor - 1
		}
		if index <= 0 {
			cursor = 0
		} else if readRecord(index) {
			cursor = index
		} else if index == 1 && !historyError {
			preview.clear()
			copy(preview.caption[:], "No history")
			cursor = 1
		}
	case 10:
		if cursor != 0 && readRecord(cursor) {
			replace(preview.number())
		}
	case 11:
		cursor = 0
		history = [512]byte{}
	case 12:
		clipboard = [32]byte{}
		if visible().mode != failed {
			copy(clipboard[:], visible().value[:])
		}
	case 13:
		if n, ok := decimal(); ok {
			replace(n)
		}
	}
	return 0
}

//go:wasmexport tasc_view
func view(state, field uint32) uint32 {
	switch field {
	case 3:
		return uint32(uintptr(unsafe.Pointer(&visible().value[0])))
	case 4:
		if historyError {
			return uint32(uintptr(unsafe.Pointer(unsafe.StringData("History unavailable\x00"))))
		}
		return uint32(uintptr(unsafe.Pointer(&visible().caption[0])))
	}
	return 0
}

func main() {}
