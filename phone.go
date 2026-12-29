package main

import (
	"net/http"
	"runtime"
	"strconv"
	"sync"
	"time"
)

// phone tells whether this is the Android app. Since 2.12 others can also see
// and touch its screen, when its owner allows it here and in Android's own question.
var phone = runtime.GOOS == "android"

// phoneBuild counts the releases of the app between two versions of the program.
var phoneBuild string

// What the phone's own side does; set by the shell.
var (
	showKeyboard = func() {}                    // the phone's keyboard, for the field that has the focus
	shareScreen  = func(on bool) {}             // asks the owner and starts, or stops; answered by screenShared
	phoneNav     = func(where string) {}        // back, home, recents, notifications
	phoneOpen    = func(what string) {}         // a page of the phone's settings
	setReachable = func(on bool) {}             // stay connected while the app is not in front
	touchReady   = func() bool { return false } // the owner turned on touching for this app
)

var navPlaces = map[string]bool{"back": true, "home": true, "recents": true, "notifications": true}

// reachable tells whether requests arrive here while the app is not in front.
func (s *settings) reachable() bool { return s.Reachable == nil || *s.Reachable }

// screenShared hears that the picture of this phone's screen started or stopped.
func (a *app) screenShared(on bool) {
	a.sharing = on
	if !on {
		theScreen.clear()
	}
	for _, s := range a.guests {
		if s.accepted && s.mode == "control" {
			s.push("shared", on)
		}
	}
	a.updateSharing() // the one who asked may have left meanwhile
}

// updateSharing ends the picture when nobody is left to see it.
func (a *app) updateSharing() {
	if !phone || !a.sharing {
		return
	}
	for _, s := range a.guests {
		if s.accepted && s.mode == "control" {
			return
		}
	}
	a.sharing = false
	theScreen.clear()
	shareScreen(false)
}

// phoneChanged tells the pages that something was allowed or taken away in the phone's settings.
func (a *app) phoneChanged() {
	a.refresh()
	for _, s := range a.guests {
		if s.win != nil {
			s.push("phone", systemState())
		}
	}
}

// pictures holds the newest picture of this phone's screen, a JPEG. The web
// view can't capture a screen, so its page takes the pictures from here.
type pictures struct {
	mu   sync.Mutex
	data []byte
	n    int
	seen int
	next chan struct{} // closed when a new one comes
}

var theScreen = &pictures{next: make(chan struct{})}

func (p *pictures) put(data []byte) {
	p.mu.Lock()
	p.data = data
	p.n++
	close(p.next)
	p.next = make(chan struct{})
	p.mu.Unlock()
}

// wanted tells whether the last picture was taken, so that none is made in vain.
func (p *pictures) wanted() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.seen == p.n
}

func (p *pictures) clear() {
	p.mu.Lock()
	p.data = nil
	p.seen = p.n
	p.mu.Unlock()
}

// after waits a moment for a picture newer than number n.
func (p *pictures) after(n int, wait time.Duration) ([]byte, int) {
	end := time.After(wait)
	for {
		p.mu.Lock()
		data, at, next := p.data, p.n, p.next
		if data != nil && at != n {
			p.seen = at
			p.mu.Unlock()
			return data, at
		}
		p.mu.Unlock()
		select {
		case <-next:
		case <-end:
			return nil, n
		}
	}
}

func (a *app) servePicture(rw http.ResponseWriter, r *http.Request, s *session) {
	ok := false
	done := make(chan struct{})
	a.post(func() { ok = a.sharing && s.kind == "host" && s.mode == "control" && a.present(s); close(done) })
	<-done
	if !ok {
		http.Error(rw, "not allowed", http.StatusForbidden)
		return
	}
	n, _ := strconv.Atoi(r.URL.Query().Get("after"))
	data, at := theScreen.after(n, 500*time.Millisecond)
	if data == nil { // the page sends the last one again
		rw.WriteHeader(http.StatusNoContent)
		return
	}
	rw.Header().Set("Content-Type", "image/jpeg")
	rw.Header().Set("X-Picture", strconv.Itoa(at))
	rw.Write(data)
}
