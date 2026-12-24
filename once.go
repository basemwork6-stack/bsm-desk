package main

import (
	"crypto/rand"
	"crypto/subtle"
	"strings"
)

// The one-time password lets one visitor in, and is then replaced. It is kept
// in memory only, so a restart makes a new one too.
const onceLetters = "abcdefghjkmnpqrstuvwxyz23456789" // none that look alike

func newOnce() string {
	b := make([]byte, 0, 6)
	for c := make([]byte, 1); len(b) < cap(b); {
		rand.Read(c)
		if n := int(c[0]); n < 256/len(onceLetters)*len(onceLetters) {
			b = append(b, onceLetters[n%len(onceLetters)])
		}
	}
	return string(b)
}

func (a *app) isOnce(pw string) bool {
	pw = strings.ToLower(strings.Join(strings.Fields(pw), ""))
	return subtle.ConstantTimeCompare([]byte(pw), []byte(a.once)) == 1
}
