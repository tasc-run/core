// SPDX-License-Identifier: MPL-2.0
package main

import "unsafe"

// Use exact rational coefficients for thousandths of the input unit.
// Each row encodes y = (x*n + offset)/d. The largest product fits int64.
type pair struct {
	from, to     string
	n, d, offset int64
}

var pairs = [...]pair{
	{"km", "mi", 1_000_000, 1_609_344, 0},
	{"kg", "lb", 100_000_000, 45_359_237, 0},
	{"C", "F", 9, 5, 160_000},
	{"L", "gal", 1_000_000_000, 3_785_411_784, 0},
	{"m", "ft", 10_000, 3_048, 0},
}

type input struct {
	digits   int64
	fraction int8 // -1 when the user has not typed a decimal point
	negative bool
}

func (in *input) push(c byte) bool {
	if (c == '.' || c == ',') && in.fraction < 0 {
		in.fraction = 0
		return true
	}
	if c < '0' || c > '9' || in.fraction == 3 || (in.fraction < 0 && in.digits >= 100_000) {
		return false
	}
	in.digits = in.digits*10 + int64(c-'0')
	if in.fraction >= 0 {
		in.fraction++
	}
	return true
}

func (in *input) erase() {
	if in.fraction != 0 {
		in.digits /= 10
	}
	if in.fraction >= 0 {
		in.fraction--
	} else if in.digits == 0 {
		in.negative = false
	}
}

func parse() (input, bool) {
	next := input{fraction: -1}
	count := 0
	for i, c := range clip {
		if c == 0 {
			break
		}
		if i == 0 && (c == '+' || c == '-') {
			next.negative = c == '-'
			continue
		}
		if !next.push(c) {
			return next, false
		}
		if c >= '0' && c <= '9' {
			count++
		}
	}
	return next, count > 0
}

func (in input) scaled() int64 {
	factor := int64(1000)
	switch in.fraction {
	case 1:
		factor = 100
	case 2:
		factor = 10
	case 3:
		factor = 1
	}
	if in.negative {
		factor = -factor
	}
	return factor * in.digits
}

func number(out []byte, negative bool, digits int64, fraction int8) int {
	var reversed [14]byte
	n := 0
	for {
		if fraction == int8(n) {
			reversed[n] = '.'
			n++
		}
		reversed[n] = '0' + byte(digits%10)
		n++
		digits /= 10
		if digits == 0 && int8(n) > fraction {
			break
		}
	}
	if negative {
		reversed[n] = '-'
		n++
	}
	for i := 0; i < n; i++ {
		out[i] = reversed[n-1-i]
	}
	return n
}

var current = input{fraction: -1}
var selected byte
var reverse, invalid bool
var caption [21]byte
var value [17]byte
var clip [32]byte

//go:wasmexport tasc_clipboard
func clipboard() uint32 {
	return uint32(uintptr(unsafe.Pointer(&clip[0])))
}

//go:wasmexport tasc_event
func event(kind, key, _ uint32) uint32 {
	switch kind {
	case 0:
		current, selected, reverse, invalid = input{fraction: -1}, 0, false, false
	case 7:
		c := byte(key)
		invalid = false
		switch c {
		case 'C':
			current = input{fraction: -1}
		case 'B':
			current.erase()
		case '~':
			current.negative = !current.negative
		case 'S':
			reverse = !reverse
		default:
			if c == '.' || (c >= '0' && c <= '9') {
				invalid = !current.push(c)
			} else {
				for i := 0; i < len("KWTLM"); i++ {
					if "KWTLM"[i] == c {
						selected, reverse = byte(i), false
					}
				}
			}
		}
	case 13:
		next, ok := parse()
		if ok {
			current = next
		}
		invalid = !ok
	}
	p := pairs[selected]
	x := current.scaled()
	from, to, top, bottom := p.from, p.to, x*p.n+p.offset, p.d
	if reverse {
		from, to, top, bottom = p.to, p.from, x*p.d-p.offset, p.n
	}
	caption = [21]byte{}
	at := number(caption[:], current.negative, current.digits, current.fraction)
	at += copy(caption[at:], " ")
	at += copy(caption[at:], from)
	at += copy(caption[at:], " > ")
	copy(caption[at:], to)

	clip = [32]byte{}
	value = [17]byte{}
	if invalid {
		copy(value[:], "Invalid input")
		return 0
	}
	// Round once, with ties away from zero, and suppress negative zero.
	negative := top < 0
	if negative {
		top = -top
	}
	result := (top + bottom/2) / bottom
	fraction := int8(3)
	for fraction > 0 && result%10 == 0 {
		result /= 10
		fraction--
	}
	if fraction == 0 {
		fraction = -1
	}
	n := number(value[:], negative && result > 0, result, fraction)
	if kind == 12 {
		copy(clip[:], value[:n])
	}
	value[n] = ' '
	copy(value[n+1:], to)
	return 0
}

//go:wasmexport tasc_view
func view(_, field uint32) uint32 {
	switch field {
	case 3:
		return uint32(uintptr(unsafe.Pointer(&value[0])))
	case 4:
		return uint32(uintptr(unsafe.Pointer(&caption[0])))
	}
	return 0
}

func main() {}
