// SPDX-License-Identifier: MPL-2.0
package main

import "github.com/tasc-run/core/experiments/timer-wasm/sdk"

var presets = [...]uint32{60, 300, 900, 1500, 2700}

const (
	defaultPreset = 3
	runningBit    = 1 << 24
)

type timer struct {
	preset  uint32
	left    uint32
	running bool
}

func decode(state uint32) timer {
	index := (state >> 16) & 0xff
	left := state & 0xffff
	if state>>25 != 0 || index == 0 || index > uint32(len(presets)) || left > presets[index-1] {
		return timer{defaultPreset, presets[defaultPreset], false}
	}
	return timer{index - 1, left, left > 0 && state&runningBit != 0}
}

func (t timer) encode() uint32 {
	state := t.left | ((t.preset + 1) << 16)
	if t.running {
		state |= runningBit
	}
	return state
}

//go:wasmexport tasc_event
func update(event, value, state uint32) uint32 {
	t := decode(state)
	switch event {
	case sdk.Restore, sdk.Suspend:
		t.running = false
	case sdk.Toggle:
		if t.left == 0 {
			t.left = presets[t.preset]
		}
		t.running = !t.running
	case sdk.Reset:
		t.left, t.running = presets[t.preset], false
	case sdk.Previous, sdk.Next:
		if !t.running {
			const count = uint32(len(presets))
			if event == sdk.Next {
				t.preset = (t.preset + 1) % count
			} else {
				t.preset = (t.preset + count - 1) % count
			}
			t.left = presets[t.preset]
		}
	case sdk.Elapsed:
		if t.running {
			if value >= t.left {
				t.left, t.running = 0, false
			} else {
				t.left -= value
			}
		}
	}
	return t.encode()
}

//go:wasmexport tasc_view
func view(state, field uint32) uint32 {
	t := decode(state)
	switch field {
	case sdk.Remaining:
		return t.left
	case sdk.Duration:
		return presets[t.preset]
	case sdk.Running:
		if t.running {
			return 1
		}
	}
	return 0
}

func main() {}
