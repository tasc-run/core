// SPDX-License-Identifier: MPL-2.0
package main

import (
	"bytes"
	"encoding/hex"
	"strings"
	"testing"
	"unsafe"
)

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
		{"back", show, home, 0}, {"up", show, home, 4}, {"open", show, timer, 4},
		{"back", show, home, 4}, {"up", show, home, 3}, {"up", show, home, 2},
		{"open", show, notes, 2}, {"home", show, home, 2}, {"down", show, home, 3},
		{"open", show, settings, 0}, {"left", textPrev, settings, 0},
		{"right", textNext, settings, 0}, {"open", textNext, settings, 0},
		{"down", show, settings, 1}, {"left", themePrev, settings, 1},
		{"right", themeNext, settings, 1}, {"open", themeNext, settings, 1},
		{"up", show, settings, 0}, {"up", show, settings, 3},
		{"up", show, settings, 2}, {"right", show, device, 0},
		{"left", show, device, 4}, {"open", show, device, 0},
		{"back", show, settings, 2}, {"down", show, settings, 3},
		{"open", show, power, 0}, {"open", saverToggle, power, 0},
		{"sensors-toggle", sensorsToggle, power, 1}, {"saver-toggle", saverToggle, power, 0},
		{"down", show, power, 1}, {"left", sensorsToggle, power, 1},
		{"back", show, settings, 3}, {"down", show, settings, 0},
		{"theme-prev", themePrev, settings, 1},
		{"text-next", textNext, settings, 0}, {"theme-next", themeNext, settings, 1},
		{"text-prev", textPrev, settings, 0}, {"back", show, home, 3},
		{"text-next", unknown, home, 3}, {"settings", show, settings, 0},
		{"down", show, settings, 1}, {"home", show, home, 3},
		{"down", show, home, 4}, {"down", show, home, 0}, {"down", show, home, 1},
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
