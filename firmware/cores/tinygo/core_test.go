// SPDX-License-Identifier: MPL-2.0
package main

import (
	"bytes"
	"encoding/hex"
	"strings"
	"testing"
	"unsafe"
)

func TestFindMeshRoutesOnlyLiveConsentedReports(t *testing.T) {
	const allowed = 1 | 2048
	for _, v := range []struct{ flags, age, hops, want uint32 }{
		{4 | 128, 0, 0, 1},
		{4, 0, 0, 2},
		{4, 1, 0, 0},
		{4, 0, 1, 0},
		{8 | 128, 899, 0, 3},
		{8 | 128, 1, 1, 0},
		{8, 0, 0, 0},
		{16, 1, 1, 4},
		{16, 1, 2, 0},
		{32, 899, 2, 5},
		{32 | 1024, 0, 0, 0},
		{32 | 1024 | 256, 899, 2, 6},
		{64, 899, 2, 7},
		{64, 900, 2, 0},
		{64, 0, 3, 0},
		{64 | 32, 0, 0, 0},
	} {
		input := v.flags | allowed
		if got := coreFindRoute(input, v.age, v.hops); got != v.want {
			t.Errorf("route %+v returned %d", v, got)
		}
		for _, invalid := range []uint32{input &^ 1, input &^ 2048, input | 2, input | 512, input | 4096} {
			if coreFindRoute(invalid, v.age, v.hops) != 0 {
				t.Errorf("accepted invalid flags %d for %+v", invalid, v)
			}
		}
	}
}

func TestCapabilityMasks(t *testing.T) {
	const all = ^uint32(0)
	const high = 1 << 31
	if coreEnabled(0, all, all) != 0 || coreEnabled(all, 0, all) != 0 || coreEnabled(all, all, 0) != 0 {
		t.Fatal("enabled a capability without support, readiness or permission")
	}
	enabled := coreEnabled(high|7, high|11, high|13)
	if enabled != high|1 || coreMissing(enabled, 0) != 0 ||
		coreMissing(enabled, high|3) != 2 || coreMissing(1, high|1) != high {
		t.Fatal("incorrect capability mask")
	}
}

type fixture struct {
	state coreState
	draft [limit + 1]byte
}

func (f *fixture) step(event uint32, text string) uint32 {
	data := []byte(text)
	return coreStep(event, &f.state, unsafe.SliceData(data), uint32(len(data)), &f.draft[0])
}

func TestABIAndNavigation(t *testing.T) {
	var f fixture
	if coreIdentity() != 2 || unsafe.Sizeof(f.state) != 516 || unsafe.Offsetof(f.state.note) != 3 {
		t.Fatal("incompatible TinyGo ABI")
	}
	if f.step(boot, "") != show || f.state != (coreState{page: home, storage: 1}) {
		t.Fatal("expected Home and usable empty storage")
	}
	for _, v := range []struct {
		line            string
		action          uint32
		page, selection byte
	}{
		{"open", show, status, 0}, {"down", unknown, status, 0},
		{"back", show, home, 0}, {"up", show, home, 5}, {"open", show, calendar, 5},
		{"back", show, home, 5}, {"up", show, home, 4}, {"open", show, timer, 4},
		{"back", show, home, 4}, {"up", show, home, 3}, {"up", show, home, 2},
		{"open", show, notes, 2}, {"home", show, home, 2}, {"down", show, home, 3},
		{"open", show, settings, 0}, {"left", textPrev, settings, 0},
		{"right", textNext, settings, 0}, {"open", textNext, settings, 0},
		{"down", show, settings, 1}, {"left", themePrev, settings, 1},
		{"right", themeNext, settings, 1}, {"open", themeNext, settings, 1},
		{"up", show, settings, 0}, {"up", show, settings, 6},
		{"open", show, finder, 0},
		{"down", show, finder, 1},
		{"left", show, finder, 0},
		{"open", show, finder, 0},
		{"back", show, settings, 6},
		{"up", show, settings, 5}, {"right", show, calendar, 5},
		{"back", show, home, 5}, {"settings", show, settings, 0}, {"up", show, settings, 6},
		{"up", show, settings, 5},
		{"up", show, settings, 4}, {"open", show, clock, 0},
		{"back", show, settings, 4}, {"up", show, settings, 3},
		{"up", show, settings, 2}, {"right", show, device, 0},
		{"left", show, device, 4}, {"open", show, device, 0},
		{"back", show, settings, 2}, {"down", show, settings, 3},
		{"open", show, power, 0}, {"open", saverToggle, power, 0},
		{"sensors-toggle", sensorsToggle, power, 1}, {"saver-toggle", saverToggle, power, 0},
		{"down", show, power, 1}, {"left", sensorsToggle, power, 1},
		{"back", show, settings, 3}, {"down", show, settings, 4}, {"clock", show, clock, 0},
		{"home", show, home, 3}, {"settings", show, settings, 0},
		{"up", show, settings, 6},
		{"up", show, settings, 5}, {"open", show, calendar, 5}, {"settings", show, settings, 0},
		{"up", show, settings, 6}, {"down", show, settings, 0},
		{"theme-prev", themePrev, settings, 1},
		{"text-next", textNext, settings, 0}, {"theme-next", themeNext, settings, 1},
		{"text-prev", textPrev, settings, 0}, {"back", show, home, 3},
		{"text-next", unknown, home, 3}, {"settings", show, settings, 0},
		{"down", show, settings, 1}, {"home", show, home, 3},
		{"down", show, home, 4}, {"down", show, home, 5}, {"calendar", show, calendar, 5},
		{"home", show, home, 5}, {"down", show, home, 0}, {"down", show, home, 1},
		{"open", show, about, 1}, {"help", help, about, 1}, {"frame", frame, about, 1},
		{"splash", show, splash, 1}, {"open", unknown, splash, 1}, {"status", show, status, 1},
		{"notes", show, notes, 1}, {"reboot", reboot, notes, 1}, {"reboot!", unknown, notes, 1},
	} {
		if got := f.step(command, v.line); got != v.action || f.state.page != v.page || f.state.selection != v.selection {
			t.Fatalf("%q returned %d, page %d, selection %d", v.line, got, f.state.page, f.state.selection)
		}
	}
}

func TestPowerAndWake(t *testing.T) {
	const missing = ^uint32(0)
	if corePower(0, 10) != 48 || corePower(0, missing) != 0 || corePower(8, 0) != 8 ||
		corePower(9, 100) != 57 || corePower(2, 100) != 34 || corePower(4, missing) != 52 {
		t.Fatal("incorrect power policy")
	}
	var f fixture
	f.step(boot, "keep")
	for _, line := range []string{"power", "up", "open", "notes", "write discard", "down"} {
		if f.step(command, line) != show {
			t.Fatalf("unexpected action for %q", line)
		}
	}
	if f.state.page != sleep || f.step(command, "wake") != show || f.state.page != home ||
		f.state.selection != 3 || string(f.state.note[:5]) != "keep\x00" {
		t.Fatal("sleep or wake changed the note or lost Settings focus")
	}
}

func TestPersistentEdits(t *testing.T) {
	var f fixture
	f.step(boot, "old")
	current := "old"
	full := strings.Repeat("è", limit/2)
	for _, v := range []struct{ line, text string }{
		{"write Caffè!", "Caffè!"},
		{"note set 610A7265626f6f740af09f8c8d", "a\nreboot\n🌍"},
		{"note set " + hex.EncodeToString([]byte(full)), full},
		{"note clear", ""},
	} {
		if f.step(command, v.line) != write || !matches(f.draft[:], []byte(v.text)) ||
			!matches(f.state.note[:], []byte(current)) {
			t.Fatal("edit changed the committed note or staged the wrong bytes")
		}
		if f.step(readback, v.text) != saved || f.state.page != notes || !matches(f.state.note[:], []byte(v.text)) {
			t.Fatal("verified readback did not commit")
		}
		current = v.text
		f.step(command, "home")
		if f.step(command, v.line) != saved || f.state.page != notes {
			t.Fatal("unchanged edit requested a redundant write")
		}
	}
	if f.state.note != [limit + 1]byte{} {
		t.Fatal("clear retained previous note bytes in RAM")
	}
	if f.draft != [limit + 1]byte{} {
		t.Fatal("clear retained previous bytes in the draft")
	}
}

func TestInvalidInputAndReadback(t *testing.T) {
	var f fixture
	f.step(boot, "old")
	original := f.state
	for _, line := range []string{
		"note clear!", "write ", "note set ", "note set 1", "note set x0", "note set 0079",
		"note set 0d", "note set c29f", "note set c080", "note set eda080", "note set f4908080",
		"write \xff", "write \t", "write " + strings.Repeat("a", 513), "note set " + strings.Repeat("61", 513),
	} {
		if f.step(command, line) != failure || f.state != original {
			t.Fatalf("invalid input accepted or changed state: %q", line)
		}
	}
	for _, actual := range []string{"ne", "newer", "bad", "n\x00w", "\xff"} {
		f.step(boot, "old")
		if f.step(command, "write new") != write || f.step(readback, actual) != failure ||
			f.state.storage != 0 || f.state.note != original.note || f.step(command, "note clear") != failure {
			t.Fatalf("unverified readback %q was trusted", actual)
		}
	}
}

func TestUnavailableStorageAndInvalidEvents(t *testing.T) {
	var f fixture
	f.step(boot, "old")
	f.step(command, "write new")
	if coreStep(readback, &f.state, nil, ^uint32(0), &f.draft[0]) != failure || f.state.storage != 0 {
		t.Fatal("failed commit must disable further writes")
	}
	if coreStep(boot, &f.state, nil, ^uint32(0), nil) != show || f.state != (coreState{page: home}) {
		t.Fatal("failed storage must allow a clean degraded boot")
	}
	if f.step(command, "notes") != show || f.step(command, "write new") != failure {
		t.Fatal("degraded device must permit navigation but block writes")
	}
	for _, stored := range []string{"\x00", "\xff", strings.Repeat("x", 513)} {
		if f.step(boot, stored) != show || f.state.storage != 0 {
			t.Fatal("invalid persisted bytes reported as usable")
		}
	}
	if f.step(boot, "new") != show || !matches(f.state.note[:], []byte("new")) || f.state.storage != 1 {
		t.Fatal("clean restart did not recover")
	}
	if coreStep(99, &f.state, nil, 0, nil) != failure || coreStep(command, nil, nil, 0, nil) != failure ||
		coreStep(command, &f.state, nil, 10, nil) != failure {
		t.Fatal("invalid input accepted")
	}
	f.state.selection = 255
	if f.step(command, "open") != failure {
		t.Fatal("invalid menu selection opened a page")
	}
}

func TestNoHeapAllocation(t *testing.T) {
	var f fixture
	line := []byte("write Caffè")
	note := bytes.TrimPrefix(line, []byte("write "))
	n := testing.AllocsPerRun(100, func() {
		coreStep(boot, &f.state, nil, 0, nil)
		coreStep(command, &f.state, &line[0], uint32(len(line)), &f.draft[0])
		coreStep(readback, &f.state, &note[0], uint32(len(note)), &f.draft[0])
	})
	if n != 0 {
		t.Fatalf("allocations per boot, write and readback: %v", n)
	}
}

func TestUTCMinutes(t *testing.T) {
	for stamp, want := range map[string]uint32{
		"2000-01-01 00:00": 15778080,
		"2000-02-29 23:59": 15864479,
		"2028-02-29 12:19": 30590659,
		"2099-12-31 23:59": 68374079,
		"1999-12-31 23:59": 0,
		"2100-01-01 00:00": 0,
		"2027-02-29 00:00": 0,
		"2028-04-31 00:00": 0,
		"2028-00-01 00:00": 0,
		"2028-12-00 00:00": 0,
		"2028-02-29T12:19": 0,
		"2028-02-29 24:00": 0,
		"2028-02-29 12:60": 0,
		"2028-02-29 12:0x": 0,
	} {
		if got := coreMinute(unsafe.StringData(stamp)); got != want {
			t.Errorf("%s: got %d, want %d", stamp, got, want)
		}
	}
	if coreMinute(nil) != 0 {
		t.Fatal("missing timestamp accepted")
	}
}

type agendaBook [16][32]byte

func (a *agendaBook) check(t *testing.T, op, slot, now, want uint32) {
	t.Helper()
	if got := coreAgenda(op, &a[0][0], slot, nil, now); got != want {
		t.Fatalf("op %d slot %d at %d: got %d, want %d", op, slot, now, got, want)
	}
}

func (a *agendaBook) put(t *testing.T, slot uint32, row [32]byte, want uint32) {
	t.Helper()
	if got := coreAgenda(1, &a[0][0], slot, &row[0], 0); got != want {
		t.Fatalf("put slot %d: got %d, want %d", slot, got, want)
	}
}

func appointment(stamp string, reminder byte) (row [32]byte) {
	copy(row[:16], stamp)
	row[16] = 'A'
	row[30] = reminder
	return row
}

func TestChronologicalOrderAndAlarmAcknowledgement(t *testing.T) {
	var book agendaBook
	row := appointment("2028-02-29 12:19", 10)
	const at = 30590659
	row[31] = 1
	book.check(t, 4, 0, 0, 0)
	book.put(t, 0, row, 1)
	book.check(t, 4, 1, 0, 1)
	book.put(t, 0, appointment("2028-02-29 12:09", 0), 2)
	book.put(t, 0, appointment("2028-02-29 12:19", 60), 3)
	book.put(t, 0, appointment("2028-02-29 11:00", 255), 4)
	for _, step := range [][3]uint32{{4, 0, 4}, {5, 0, 3}, {4, 4, 2}, {4, 2, 1}, {4, 1, 3}, {4, 3, 4}, {5, 4, 3}, {5, 3, 1}} {
		book.check(t, step[0], step[1], 0, step[2])
	}
	book.check(t, 6, 0, 0, 0)
	book.check(t, 6, 0, at-61, 0)
	book.check(t, 6, 0, at-60, 3)
	book.check(t, 6, 0, at, 3)
	book.check(t, 3, 3, 0, 3)
	book.check(t, 6, 0, at-10, 1)
	book.check(t, 3, 1, 0, 1)
	row[16] = 'B'
	row[31] = 0
	book.put(t, 1, row, 1)
	book.check(t, 6, 0, at, 2)
	book.check(t, 3, 2, 0, 2)
	book.check(t, 6, 0, at, 0)
	row[30] = 0
	book.put(t, 1, row, 1)
	book.check(t, 6, 0, at, 1)
	book.check(t, 3, 1, 0, 1)
	row[15] = '8'
	book.put(t, 1, row, 1)
	book.check(t, 6, 0, at, 1)
}

func TestAtomicAgendaValidationAndReuse(t *testing.T) {
	var book agendaBook
	row := appointment("2000-01-01 00:00", 0)
	book.put(t, 1, row, 20)
	book.check(t, 2, 0, 0, 20)
	for i := uint32(1); i <= 16; i++ {
		book.put(t, 0, row, i)
	}
	before := book
	book.put(t, 0, row, 19)
	for _, bad := range [][3]byte{{0, 0, 17}, {16, ' ', 18}, {16, 127, 18}, {18, 'x', 18}, {30, 1, 20}} {
		candidate := row
		candidate[bad[0]] = bad[1]
		book.put(t, 1, candidate, uint32(bad[2]))
	}
	book.check(t, 3, 17, 0, 20)
	book.check(t, 7, 1, 0, 20)
	book.check(t, 1, 1, 0, 20)
	if book != before {
		t.Fatal("failed operation changed agenda")
	}
	book.check(t, 2, 7, 0, 7)
	if book[6] != ([32]byte{}) {
		t.Fatal("deleted row retained data")
	}
	book.put(t, 0, row, 7)
	book.check(t, 0, 0, 0, 0)
	book[15][31] = 2
	corrupt := book
	for op := uint32(0); op <= 6; op++ {
		book.check(t, op, 1, ^uint32(0), 20)
	}
	if book != corrupt {
		t.Fatal("corrupt store was modified")
	}
}

func TestFormatUTCAndRejectOutOfRangeWithoutWriting(t *testing.T) {
	var stamp [16]byte
	for utc := uint32(15778080); utc < 68374080; utc += 1440 {
		if coreStamp(utc, &stamp[0]) != 1 || coreMinute(&stamp[0]) != utc {
			t.Fatalf("UTC round trip failed for %d", utc)
		}
	}
	if coreStamp(68374079, &stamp[0]) != 1 || string(stamp[:]) != "2099-12-31 23:59" {
		t.Fatal("last minute unavailable")
	}
	for _, invalid := range []uint32{0, 15778079, 68374080, ^uint32(0)} {
		if coreStamp(invalid, &stamp[0]) != 0 || string(stamp[:]) != "2099-12-31 23:59" || coreZone(35676200, 139650300, invalid) != 1440 {
			t.Fatalf("invalid UTC minute %d was accepted or modified output", invalid)
		}
	}
	if coreStamp(15778080, nil) != 0 {
		t.Fatal("missing buffer accepted")
	}
}

func TestOfflineZoneCoverageAndSummerTime(t *testing.T) {
	// At 01:00 UTC on 26 March and 29 October, 2028 (leap year).
	const spring, autumn = 30627420, 30939900
	for _, place := range [][3]int32{
		{41902800, 12496400, 60}, {45464200, 9190000, 60},
		{48856600, 2352200, 60}, {52520000, 13405000, 60}, {51507400, -127800, 0},
	} {
		lat, lon, base := place[0], place[1], place[2]
		if coreZone(lat, lon, spring-1) != base || coreZone(lat, lon, spring) != base+60 ||
			coreZone(lat, lon, autumn-1) != base+60 || coreZone(lat, lon, autumn) != base {
			t.Errorf("wrong transition at %v", place)
		}
	}
	if coreZone(35676200, 139650300, spring) != 540 || coreZone(35676200, 139650300, autumn) != 540 {
		t.Error("Tokyo must remain fixed")
	}
	if coreZone(41902800+250000, 12496400-250000, spring) != 120 ||
		coreZone(41902800+250001, 12496400, spring) != 1440 ||
		coreZone(0, 0, spring) != 1440 || coreZone(-1<<31, 1<<31-1, spring) != 1440 {
		t.Error("incorrect zone coverage")
	}
}

func TestInternationalTransitionsAndFractionalOffsets(t *testing.T) {
	for _, v := range []struct {
		lat, lon       int32
		before         uint32
		previous, next int32
	}{
		{40712800, -74006000, 30607619, -300, -240},  // New York
		{-33868800, 151209300, 30636959, 660, 600},   // Sydney, April
		{-33868800, 151209300, 30899039, 600, 660},   // Sydney, October
		{47566667, -52716667, 15910770, -210, -150},  // St John's, 03:31 UTC
		{-13833333, -171733333, 22087319, -600, 840}, // Apia, 2011 date line
	} {
		if coreZone(v.lat, v.lon, v.before) != v.previous || coreZone(v.lat, v.lon, v.before+1) != v.next {
			t.Errorf("incorrect transition at %+v", v)
		}
	}
	if coreZone(27717400, 85324000, 15778080) != 345 || coreZone(-43950000, -176550000, 68374079) != 825 ||
		coreZone(41051389, -86603056, 30607619) != 1440 {
		t.Error("wrong fractional offset or ambiguous mapping")
	}
}
