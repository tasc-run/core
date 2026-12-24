// SPDX-License-Identifier: MPL-2.0
package main

import (
	"bytes"
	"encoding/hex"
	"strings"
	"testing"
	"unicode"
	"unicode/utf8"
	"unsafe"
)

func TestNotesValid(t *testing.T) {
	// Includes both kinds of RuneError: invalid UTF-8 and a literal U+FFFD.
	check := func(s string) {
		want := len(s) <= 512 && utf8.ValidString(s) && strings.IndexFunc(s, func(r rune) bool {
			return r != '\n' && unicode.IsControl(r)
		}) == -1
		data := []byte(s)
		if (notesValid(unsafe.SliceData(data), uint32(len(data))) == 1) != want {
			t.Fatalf("unexpected validation for %x", data)
		}
	}
	for i := 0; i <= 65535; i++ {
		check(string([]byte{byte(i >> 8), byte(i)}))
	}
	for _, s := range []string{"", "\x00", "\n", "\t", "Caffè\n☀️", "\uFFFD", "\U0010FFFF", "\xed\xa0\x80", "\xf4\x90\x80\x80", strings.Repeat("è", 256), strings.Repeat("é", 256) + "x"} {
		check(s)
	}
}

func TestNotesDecode(t *testing.T) {
	for _, s := range []string{"", "a", "g0", "-2", "00", "0001", "fF00", "01", "8081", "0a", "43616666c3a9", strings.Repeat("aA", 512), strings.Repeat("aa", 513)} {
		b := []byte(s)
		want, err := hex.DecodeString(s)
		valid := err == nil && len(want) > 0 && len(want) <= 512 && bytes.IndexByte(want, 0) < 0
		dst := bytes.Repeat([]byte{0xff}, 514)
		if (notesDecode(unsafe.SliceData(b), uint32(len(b)), &dst[0]) == 1) != valid {
			t.Fatalf("unexpected result for %q", s)
		}
		if dst[513] != 0xff || valid && !bytes.Equal(dst[:len(want)+1], append(want, 0)) {
			t.Fatalf("invalid output for %q", s)
		}
	}
}
