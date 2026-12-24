package main

import (
	"log"
	"math"
)

type inputEvent struct {
	K string  `json:"k"` // m move, b button, w wheel, k key, t text, up release all
	X float64 `json:"x"`
	Y float64 `json:"y"`
	B int     `json:"b"`
	D int     `json:"d"`
	C string  `json:"c"`
	T string  `json:"t"`
}

type inputBackend interface {
	move(x, y float64) // 0..1 across the main screen
	area(s screen)     // the screen that move is about; none means the main one
	button(b int, down bool)
	wheel(dx, dy int)
	key(code [2]uint16, down bool)
	text(s string)
	cursor() string // the pointer's shape now, as a CSS name
	refused() bool  // Windows took no input at all the last time
	blocked() bool  // Windows ignored the last move: a window with higher rights is in front
}

// injector applies the remote side's events and remembers what is held down, so
// that nothing stays stuck when the session ends.
type injector struct {
	backend inputBackend
	keys    map[string]bool
	buttons map[int]bool
	ignored int // moves in a row without effect
	moves   int
	clicks  int
	keyed   int
}

func newInjector() *injector {
	return &injector{backend: newInputBackend(), keys: map[string]bool{}, buttons: map[int]bool{}}
}

func limit(v, lo, hi float64) float64 {
	if math.IsNaN(v) {
		return lo
	}
	return min(hi, max(lo, v))
}

func (i *injector) apply(e inputEvent) {
	switch e.K {
	case "m":
		i.moves++
		i.backend.move(limit(e.X, 0, 1), limit(e.Y, 0, 1))
		if i.backend.blocked() {
			i.ignored++
		} else {
			i.ignored = 0
		}
	case "b":
		if e.B < 0 || e.B > 4 || (e.D == 0 && !i.buttons[e.B]) {
			return
		}
		i.backend.button(e.B, e.D != 0)
		if e.D != 0 {
			if i.clicks++; i.clicks <= 3 {
				log.Printf("click %d: button %d, moves ignored %d", i.clicks, e.B, i.ignored)
			}
		}
		i.buttons[e.B] = e.D != 0
	case "w":
		i.backend.wheel(int(math.Round(limit(e.X, -2400, 2400))), int(math.Round(limit(e.Y, -2400, 2400))))
	case "k":
		code, ok := keymap[e.C]
		if !ok || (e.D == 0 && !i.keys[e.C]) {
			return
		}
		i.keyed++
		i.backend.key(code, e.D != 0)
		i.keys[e.C] = e.D != 0
	case "t": // from a phone's keyboard, which has letters and not keys
		i.keyed++
		i.backend.text(clip(e.T, 200))
	case "up":
		i.releaseAll()
	}
}

func (i *injector) releaseAll() {
	for c, down := range i.keys {
		if down {
			i.backend.key(keymap[c], false)
		}
	}
	for b, down := range i.buttons {
		if down {
			i.backend.button(b, false)
		}
	}
	clear(i.keys)
	clear(i.buttons)
}
