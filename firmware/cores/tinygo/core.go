// SPDX-License-Identifier: MPL-2.0
package main

import (
	_ "embed"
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
	calendar
	clock
	finder
)

var menu = [...]byte{status, about, notes, settings, timer, calendar}

const menuSize = byte(len(menu))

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

// Find mesh policy. Adapters supply local consent, session and replay checks.
// Only direct reception lets a witness report its own approximate position.
//
//export tasc_find_route
func coreFindRoute(flags, age, hops uint32) uint32 {
	const (
		consent = 1 << iota
		blocked
		origin
		witness
		relay
		gateway
		owner
		fresh
		online
		duplicate
		full
		session
	)
	if flags&^0xfff != 0 || flags&(consent|session) != consent|session ||
		flags&(blocked|duplicate) != 0 || age >= 900 || hops > 2 {
		return 0
	}
	switch flags & (origin | witness | relay | gateway | owner) {
	case origin:
		if age == 0 && hops == 0 {
			if flags&fresh != 0 {
				return 1
			}
			return 2
		}
	case witness:
		if hops == 0 && flags&fresh != 0 {
			return 3
		}
	case relay:
		if hops < 2 {
			return 4
		}
	case gateway:
		if flags&online != 0 {
			return 6
		}
		if flags&full == 0 {
			return 5
		}
	case owner:
		return 7
	}
	return 0
}

// Like the Rust Core, accept two simulated peer slots. Local controls use
// phone zero. A peer can request pairing but cannot approve an association.
//
//export tasc_find
func coreFind(state, event, phone uint32) uint32 {
	const (
		ring    = 64
		found   = 128
		invalid = ^uint32(0)
	)
	phase, owner, flags := state&15, (state>>4)&3, state>>6
	var valid bool
	switch phase {
	case 0, 1:
		valid = owner == 0 && flags == 0
	case 2, 4, 6:
		valid = (owner == 1 || owner == 2) && flags == 0
	case 3:
		valid = (owner == 1 || owner == 2) && (flags == 0 || flags == 2 || flags == 3)
	case 5:
		valid = (owner == 1 || owner == 2) && flags <= 1
	}
	if !valid || phone > 2 {
		return invalid
	}
	bound := owner << 4
	if phone != 0 {
		switch {
		case event == 2 && phase == 1:
			return (phone << 4) | 2
		case event == 8 && phone == owner && (phase == 4 || phase == 5):
			return bound | 3
		case event == 9 && phone == owner && phase == 3:
			return bound | 4
		case event == 10 && phone == owner && phase == 3:
			return state | found
		case event == 11 && state&ring == 0 && ((phone == owner && state&found != 0) ||
			(phone != owner && phase == 5)):
			return state | ring
		}
		return invalid
	}
	switch {
	case event == 1 && phase == 0:
		return 1
	case event == 3 && phase == 2:
		return bound | 3
	case (event == 4 || event == 13) && (phase == 1 || phase == 2):
		return 0
	case event == 5 && phase >= 3 && phase <= 5:
		return bound | 6
	case event == 6 && phase == 6:
		return bound | 3
	case event == 7 && phase >= 3:
		return 0
	case event == 12 && state&ring != 0:
		return state &^ ring
	case event == 13 && phase == 4:
		return bound | 5
	case event == 14:
		if phase < 3 {
			return 0
		}
		return bound | 6
	case event == 15 && phase == 3:
		return bound | 3
	}
	return invalid
}

// Every fourth year in 2000..2099 is leap, including 2000.
// 1 January 2000 is day 10,957 of the Unix epoch.
//
//export tasc_minute
func coreMinute(stamp *byte) uint32 {
	if stamp == nil {
		return 0
	}
	s := unsafe.Slice(stamp, 16)
	for i, c := range s {
		var valid bool
		switch i {
		case 0:
			valid = c == '2'
		case 1:
			valid = c == '0'
		case 4, 7:
			valid = c == '-'
		case 10:
			valid = c == ' '
		case 13:
			valid = c == ':'
		default:
			valid = c >= '0' && c <= '9'
		}
		if !valid {
			return 0
		}
	}
	pair := func(i int) uint32 { return uint32(s[i]-'0')*10 + uint32(s[i+1]-'0') }
	year, month, day, hour, minute := pair(2), pair(5), pair(8), pair(11), pair(14)
	if month < 1 || month > 12 || day == 0 || hour > 23 || minute > 59 {
		return 0
	}
	months := monthsIn(year)
	if day > months[month-1] {
		return 0
	}
	days := startDay(year) + day - 1
	for _, length := range months[:month-1] {
		days += length
	}
	return days*1440 + hour*60 + minute
}

func startDay(year uint32) uint32 { return 10957 + year*365 + (year+3)/4 }
func monthsIn(year uint32) [12]uint32 {
	months := [...]uint32{31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31}
	if year%4 == 0 {
		months[1] = 29
	}
	return months
}
func utcYear(utc uint32) (uint32, bool) {
	day := utc / 1440
	if day < startDay(0) || day >= startDay(100) {
		return 0, false
	}
	// Within this century ignoring leap days overestimates by at most one.
	year := (day - startDay(0)) / 365
	if day < startDay(year) {
		year--
	}
	return year, true
}

// out has room for 16 bytes without a terminator.
//
//export tasc_stamp
func coreStamp(utc uint32, out *byte) uint32 {
	year, ok := utcYear(utc)
	if !ok || out == nil {
		return 0
	}
	day := utc/1440 - startDay(year)
	month := uint32(1)
	for _, length := range monthsIn(year) {
		if day < length {
			break
		}
		day -= length
		month++
	}
	stamp := unsafe.Slice(out, 16)
	copy(stamp, "2000-00-00 00:00")
	pair := func(i int, value uint32) {
		stamp[i] = '0' + byte(value/10)
		stamp[i+1] = '0' + byte(value%10)
	}
	pair(2, year)
	pair(5, month)
	pair(8, day+1)
	pair(11, utc/60%24)
	pair(14, utc%60)
	return 1
}

// A shared, immutable table. See docs/time-zones.md for layout and limits.
//
//go:embed zones.bin
var zones string

func zoneShort(pos int) int {
	return int(zones[pos]) | int(zones[pos+1])<<8
}

func zoneWord(pos int) uint32 {
	return uint32(zoneShort(pos)) | uint32(zoneShort(pos+2))<<16
}

//export tasc_zone
func coreZone(lat, lon int32, utc uint32) int32 {
	year, ok := utcYear(utc)
	if !ok || lat < -90000000 || lat > 90000000 || lon < -180000000 || lon > 180000000 {
		return 1440
	}
	block := year / 20
	minute := utc - startDay(block*20)*1440
	count := zoneShort(0)
	offset := int32(1440)
	for i := 0; i < count; i++ {
		pos := 2 + i*18
		y := int32(zoneWord(pos))
		if y > lat+250000 {
			break
		}
		x := int32(zoneWord(pos + 4))
		if y < lat-250000 || x < lon-250000 || x > lon+250000 {
			continue
		}
		// The first sample covers minute zero. Find the last sample <= minute.
		start := zoneShort(pos + 8 + 2*int(block))
		lo, hi := 0, int(zones[start])
		for lo+1 < hi {
			mid := (lo + hi) / 2
			if zoneWord(start+1+4*mid)>>8 <= minute {
				lo = mid
			} else {
				hi = mid
			}
		}
		next := (int32(zones[start+1+4*lo]) - 64) * 15
		if offset != 1440 && offset != next {
			return 1440
		}
		offset = next
	}
	return offset
}

const badAgenda = 20

func appointmentTime(record []byte) (uint32, uint32) {
	at := coreMinute(&record[0])
	if at == 0 {
		return 0, 17
	}
	padding, named := false, false
	for _, b := range record[16:30] {
		if b == 0 {
			padding = true
		} else if padding || b < 32 || b > 126 {
			return 0, 18
		} else if b != ' ' {
			named = true
		}
	}
	if !named {
		return 0, 18
	}
	switch record[30] {
	case 0, 10, 60, 255:
		return at, 0
	default:
		return 0, badAgenda
	}
}

// records points to 16 writable rows. Only an upsert reads entry, a
// separate 32-byte appointment owned by the caller.
//
//export tasc_agenda
func coreAgenda(op uint32, records *byte, slot uint32, entry *byte, now uint32) uint32 {
	if records == nil || slot > 16 || op > 6 {
		return badAgenda
	}
	rows := (*[16][32]byte)(unsafe.Pointer(records))
	var times [16]uint32
	var available, alarm uint32
	earliest := ^uint32(0)
	// Validate the entire store before applying even a single-byte change.
	for i := range rows {
		row := &rows[i]
		if row[0] == 0 {
			for _, b := range row {
				if b != 0 {
					return badAgenda
				}
			}
			if available == 0 {
				available = uint32(i) + 1
			}
			continue
		}
		at, code := appointmentTime(row[:])
		if code != 0 || row[31] > 1 {
			return badAgenda
		}
		times[i] = at
		if op == 6 && row[31] == 0 && row[30] != 255 {
			due := at - uint32(row[30])
			if due <= now && due < earliest {
				earliest = due
				alarm = uint32(i) + 1
			}
		}
	}
	if op == 0 {
		return 0
	}
	if op == 6 {
		return alarm
	}
	if slot != 0 && times[slot-1] == 0 {
		return badAgenda
	}
	switch op {
	case 1:
		if entry == nil {
			return badAgenda
		}
		candidate := unsafe.Slice(entry, 32)
		at, code := appointmentTime(candidate)
		if code != 0 {
			return code
		}
		target := slot
		if target == 0 {
			target = available
		}
		if target == 0 {
			return 19
		}
		row := &rows[target-1]
		if times[target-1] != at || row[30] != candidate[30] {
			row[31] = 0
		}
		copy(row[:31], candidate[:31])
		return target
	case 2, 3:
		if slot == 0 {
			return badAgenda
		}
		row := &rows[slot-1]
		if op == 2 {
			clear(row[:])
		} else {
			row[31] = 1
		}
		return slot
	case 4, 5:
		// The low four bits break ties by slot. Unsigned subtraction
		// orders candidates in a ring, with slot zero outside the dates.
		var origin uint32
		if slot != 0 {
			origin = times[slot-1]*16 + slot - 1
		}
		selected, best := slot, ^uint32(0)
		for i, at := range times {
			if at == 0 {
				continue
			}
			key := at*16 + uint32(i)
			distance := key - origin
			if op == 5 {
				distance = origin - key
			}
			if distance != 0 && distance <= best {
				selected = uint32(i) + 1
				best = distance
			}
		}
		return selected
	}
	return badAgenda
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
		enterNotes(state)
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

func enterNotes(state *coreState) {
	state.page = notes
	if state.selection >= menuSize {
		state.selection = notes - status
	}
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
	case is(line, "calendar"):
		state.page = calendar
	case is(line, "finder"):
		state.page, state.selection = finder, 0
	case is(line, "clock"):
		state.page, state.selection = clock, 0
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
	case is(line, "back") && state.page == finder:
		state.page, state.selection = settings, 6
	case is(line, "back") && state.page == clock:
		state.page, state.selection = settings, 4
	case is(line, "back") && (state.page == device || state.page == power):
		state.page, state.selection = settings, 2+state.page-device
	case is(line, "back"), is(line, "home"):
		if state.page == settings || state.page == device || state.page == power || state.page == clock || state.page == finder {
			state.selection = settings - status
		} else if state.page == timer {
			state.selection = timer - status
		} else if state.page == calendar {
			state.selection = menuSize - 1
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
		state.page = menu[state.selection]
		if state.page == settings {
			state.selection = 0
		}
	case state.page == settings:
		return settingsCommand(state, line)
	case state.page == finder:
		if is(line, "left") || is(line, "right") || is(line, "up") || is(line, "down") {
			state.selection ^= 1
		} else if !is(line, "open") {
			return unknown
		}
	case state.page == device && (is(line, "left") || is(line, "up")):
		state.selection = (state.selection + 4) % 5
	case state.page == device && (is(line, "right") || is(line, "down") || is(line, "open")):
		state.selection = (state.selection + 1) % 5
	case state.page == power:
		return powerCommand(state, line)
	default:
		return unknown
	}
	if state.page != settings && state.selection >= menuSize {
		state.selection = 0
	}
	return show
}

func settingsCommand(state *coreState, line []byte) uint32 {
	switch {
	case is(line, "up"):
		state.selection = (state.selection + 6) % 7
		return show
	case is(line, "down"):
		state.selection = (state.selection + 1) % 7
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
		case 4:
			state.page, state.selection = clock, 0
		case 5:
			state.page = calendar
		case 6:
			state.page, state.selection = finder, 0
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
		enterNotes(state)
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
