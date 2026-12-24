package main

import (
	"errors"
	"log"
	"sync/atomic"
	"time"

	"github.com/atotto/clipboard"
)

func clipboardWrite(s string) error { return clipboard.WriteAll(s) }

// clipKeeper is the only place that touches the clipboard. Another program can
// make a clipboard call wait for as long as it likes, so nothing else in this
// program ever waits for it.
type clipKeeper struct {
	sharing atomic.Bool // some session shares copied text
	jobs    chan func()
	copied  func(text string) // new text, while sharing
	seen    string
}

func newClipKeeper(copied func(string)) *clipKeeper {
	c := &clipKeeper{jobs: make(chan func(), 16), copied: copied}
	go c.run()
	return c
}

func (c *clipKeeper) run() {
	c.seen = clipboardStamp()
	tick := time.NewTicker(700 * time.Millisecond)
	failed := 0
	for {
		select {
		case f := <-c.jobs:
			f()
		case <-tick.C:
			now := clipboardStamp()
			if now == c.seen {
				continue
			}
			if !c.sharing.Load() { // left alone, and not even read
				c.seen = now
				continue
			}
			t, err := clipboardRead()
			if err != nil {
				if failed++; failed < 4 {
					continue // another program is using it just now
				}
			} else if t != "" && len(t) <= maxClip {
				c.copied(t)
			}
			failed, c.seen = 0, now
		}
	}
}

func (c *clipKeeper) do(f func()) bool {
	select {
	case c.jobs <- f:
		return true
	default:
		log.Print("clipboard is stuck in another program")
		return false
	}
}

// share starts or stops sharing. Only text copied from now on is shared.
func (c *clipKeeper) share(on bool) {
	if on && !c.sharing.Load() {
		c.do(func() { c.seen = clipboardStamp(); c.sharing.Store(true) })
	} else if !on {
		c.do(func() { c.sharing.Store(false) })
	}
}

func (c *clipKeeper) write(t string) {
	c.do(func() {
		if err := clipboardReady(); err != nil {
			log.Print("clipboard: ", err)
			return
		}
		if err := clipboardWrite(t); err != nil {
			log.Print("clipboard: ", err)
		}
		c.seen = clipboardStamp()
	})
}

// read is for a person's own paste button, and gives up after a second.
func (c *clipKeeper) read() (string, error) {
	got := make(chan string, 1)
	c.do(func() { t, _ := clipboardRead(); got <- t })
	select {
	case t := <-got:
		return t, nil
	case <-time.After(time.Second):
		return "", errors.New("clipboard is busy")
	}
}
