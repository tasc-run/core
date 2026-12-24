// SPDX-License-Identifier: MPL-2.0
// Package sdk defines the tasc.events.v1 event and countdown view identifiers.
package sdk

const (
	Restore uint32 = iota
	Toggle
	Reset
	Previous
	Next
	Elapsed
	Suspend
)

const (
	Remaining uint32 = iota
	Duration
	Running
)
