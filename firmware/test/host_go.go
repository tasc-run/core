// SPDX-License-Identifier: MPL-2.0
// Standard Go only. TinyGo exports the same names directly from core.go.
package main

import "C"
import "unsafe"

//export tasc_identity
func tasc_identity() uint32 { return coreIdentity() }

//export tasc_step
func tasc_step(event uint32, state unsafe.Pointer, input *byte, length uint32, draft *byte) uint32 {
	return coreStep(event, (*coreState)(state), input, length, draft)
}
