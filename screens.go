package main

import (
	"fmt"
	"log"
	"strings"
	"time"
)

// screen is one of this computer's displays. N counts from 1 in the order in
// which the browser names them, "Screen 1", "Screen 2".
type screen struct {
	N    int  `json:"n"`
	ID   int  `json:"-"` // the number inside the browser's own name for it
	X    int  `json:"-"`
	Y    int  `json:"-"`
	W    int  `json:"w"`
	H    int  `json:"h"`
	Main bool `json:"main"`
}

// findScreen tells which screen the browser is capturing, from its name for the
// source ("screen:2:0"), or else the one that was asked for, or else from the
// size of the picture.
func findScreen(list []screen, source string, w, h int, otherwise screen) screen {
	var id int
	if n, _ := fmt.Sscanf(strings.TrimPrefix(source, "screen:"), "%d", &id); n == 1 {
		for _, s := range list {
			if s.ID == id {
				return s
			}
		}
	}
	if otherwise.N != 0 {
		return otherwise
	}
	var same, main []screen
	for _, s := range list {
		if s.W == w && s.H == h {
			same = append(same, s)
		}
		if s.Main {
			main = append(main, s)
		}
	}
	if len(same) == 1 {
		return same[0]
	}
	if len(main) == 1 {
		return main[0]
	}
	return screen{}
}

// showScreen captures another screen for the visitor. The browser picks its
// source by a setting that holds for a whole browser, so each further screen
// gets a small window with a browser of its own, connected to the visitor directly.
func (a *app) showScreen(h *session, n int) error {
	list := screens()
	if n < 1 || n > len(list) || h.mode != "control" {
		return errNotAllowed
	}
	a.closeScreen(h)
	if n == h.base.N {
		a.watchScreen(h, h.base)
		return nil
	}
	s := &session{kind: "screen", parent: h, accepted: true, base: list[n-1]}
	h.other = s
	a.open(s, windowOptions{File: "screen.html", Title: "BSM Desk", Width: 200, Height: 120, OffScreen: true, Source: fmt.Sprintf("Screen %d", n),
		OnClosed: func() {
			if h.other == s { // it ended by itself
				h.other = nil
				a.watchScreen(h, h.base)
				h.push("screen-failed", nil)
			}
		}})
	time.AfterFunc(12*time.Second, func() {
		a.post(func() {
			if h.other == s && s.shown.N == 0 && s.win != nil {
				log.Print("the further screen was not captured in time")
				s.win.Close()
			}
		})
	})
	return nil
}

func (a *app) closeScreen(h *session) {
	if s := h.other; s != nil {
		h.other = nil
		if s.win != nil {
			s.win.Close()
		}
	}
}

// watchScreen points the visitor's mouse and pen at the screen being shown.
func (a *app) watchScreen(h *session, s screen) {
	h.shown = s
	a.input.releaseAll()
	a.input.backend.area(s)
	clearDrawing()
	log.Printf("showing screen %d, %dx%d at %d,%d", s.N, s.W, s.H, s.X, s.Y)
	h.push("screen", map[string]any{"n": s.N, "list": screens()})
}

// ---------- history and address book ----------

type visit struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Mode  string `json:"mode"`
	In    bool   `json:"in"` // the other device connected to this one
	Start int64  `json:"start"`
	Secs  int    `json:"secs"`
}

type contact struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Note string `json:"note,omitempty"`
}

const maxVisits = 200

func (a *app) beginVisit(s *session, in bool) {
	s.visit = &visit{ID: s.peerID, Name: a.nameOf(s.peerID), Mode: s.mode, In: in, Start: time.Now().Unix()}
	if in && s.visit.Name == s.peerID && s.name != "" {
		s.visit.Name = s.name
	}
	a.set.History = append([]*visit{s.visit}, a.set.History...)
	a.set.History = a.set.History[:min(len(a.set.History), maxVisits)]
	a.set.save()
	a.refresh()
}

func (a *app) endVisit(s *session) {
	if s.visit != nil {
		s.visit.Secs = int(time.Now().Unix() - s.visit.Start)
		s.visit = nil
		a.set.save()
		a.refresh()
	}
}

func (a *app) inBook(id string) *contact {
	for i := range a.set.Book {
		if a.set.Book[i].ID == id {
			return &a.set.Book[i]
		}
	}
	return nil
}

func (a *app) saveContact(c contact) string {
	c.Name, c.Note = clip(strings.TrimSpace(c.Name), 60), clip(strings.TrimSpace(c.Note), 200)
	if !reID.MatchString(c.ID) {
		return "رقم الجهاز مكوّن من 9 أرقام"
	}
	if old := a.inBook(c.ID); old != nil {
		*old = c
	} else {
		a.set.Book = append(a.set.Book, c)
	}
	a.set.save()
	a.refresh()
	return ""
}

func (a *app) removeContact(id string) {
	list := []contact{}
	for _, c := range a.set.Book {
		if c.ID != id {
			list = append(list, c)
		}
	}
	a.set.Book = list
	a.set.save()
	a.refresh()
}
