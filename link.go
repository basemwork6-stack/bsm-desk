package main

import (
	"crypto/cipher"
	"encoding/binary"
	"encoding/json"
	"regexp"
	"sync"
	"time"
)

const (
	helloTimeout = 9 * time.Second
	maxLinks     = 24
)

var (
	reID    = regexp.MustCompile(`^[1-9]\d{8}$`)
	reRelay = regexp.MustCompile(`^[0-9a-f]{48}$`)
	reHex32 = regexp.MustCompile(`^[0-9a-f]{32}$`)
)

// wireMsg is what travels over a transport. Transports are not trusted: they may
// read, drop, repeat or forge messages.
type wireMsg struct {
	T    string `json:"t"`
	Sid  string `json:"sid"`
	From string `json:"from,omitempty"`
	Pub  string `json:"pub,omitempty"`
	Na   string `json:"na,omitempty"`
	Nb   string `json:"nb,omitempty"`
	R    string `json:"r,omitempty"`
	N    uint32 `json:"n,omitempty"`
	Ct   string `json:"ct,omitempty"`
}

type message map[string]any

func (m message) str(k string) string { s, _ := m[k].(string); return s }

// link is one end-to-end encrypted session between two device numbers.
type link struct {
	hub       *hub
	sid, role string
	peerID    string
	na        string
	tx, rx    cipher.AEAD
	ready     bool
	closed    bool
	seq       uint32
	seen      map[uint32]bool
	timer     *time.Timer
	onReady   func()
	onMessage func(message)
	onClose   func(reason string)
}

// hub keeps the links. Callbacks run through post, one at a time.
type hub struct {
	mu         sync.Mutex
	id         string
	keys       *keyPair
	send       func(to string, m wireMsg)
	post       func(func())
	onIncoming func(*link)
	links      map[string]*link
	pending    map[string]bool
	hellos     []time.Time
}

func newHub(id string, keys *keyPair, send func(string, wireMsg), post func(func())) *hub {
	return &hub{id: id, keys: keys, send: send, post: post, links: map[string]*link{}, pending: map[string]bool{}}
}

func (l *link) setKeys(peerPub, na, nb string) error {
	caller, callee := l.hub.id, l.peerID
	if l.role == "callee" {
		caller, callee = callee, caller
	}
	a, b, err := l.hub.keys.sessionKeys(peerPub, na, nb, l.sid+"|"+caller+"|"+callee)
	if err != nil {
		return err
	}
	if l.role == "caller" {
		l.tx, l.rx = a, b
	} else {
		l.tx, l.rx = b, a
	}
	l.ready = true
	return nil
}

func nonce(n uint32) []byte {
	iv := make([]byte, 12)
	binary.BigEndian.PutUint32(iv[8:], n)
	return iv
}

func (l *link) Send(m message) {
	l.hub.mu.Lock()
	if !l.ready || l.closed {
		l.hub.mu.Unlock()
		return
	}
	l.seq++
	n := l.seq
	l.hub.mu.Unlock()
	data, _ := json.Marshal(m)
	l.hub.send(l.peerID, wireMsg{T: "x", Sid: l.sid, R: l.role, N: n, Ct: b64.EncodeToString(l.tx.Seal(nil, nonce(n), data, nil))})
}

func (l *link) Close(reason string) {
	l.Send(message{"type": "bye", "reason": reason})
	l.end("local")
}

func (l *link) isClosed() bool { l.hub.mu.Lock(); defer l.hub.mu.Unlock(); return l.closed }
func (l *link) isReady() bool  { l.hub.mu.Lock(); defer l.hub.mu.Unlock(); return l.ready }

func (l *link) end(reason string) {
	l.hub.mu.Lock()
	was := l.closed
	l.closed = true
	delete(l.hub.links, l.sid)
	if l.timer != nil {
		l.timer.Stop()
	}
	l.hub.mu.Unlock()
	if !was {
		l.hub.post(func() {
			if l.onClose != nil {
				l.onClose(reason)
			}
		})
	}
}

// Dial starts a session with a device number. Set the callbacks before the
// posted events run, that is, in the same turn.
func (h *hub) Dial(peer string) *link {
	l := &link{hub: h, sid: randomHex(16), role: "caller", peerID: peer, na: randomHex(16), seen: map[uint32]bool{}}
	h.mu.Lock()
	h.links[l.sid] = l
	l.timer = time.AfterFunc(helloTimeout, func() { l.end("offline") })
	h.mu.Unlock()
	hello := wireMsg{T: "hello", Sid: l.sid, From: h.id, Pub: h.keys.pub, Na: l.na}
	h.send(peer, hello)
	// Repeated, because the local network may lose a message
	for _, d := range []time.Duration{1500, 4000} {
		time.AfterFunc(d*time.Millisecond, func() {
			if !l.isReady() && !l.isClosed() {
				h.send(peer, hello)
			}
		})
	}
	return l
}

func (h *hub) Receive(m wireMsg) {
	if !reHex32.MatchString(m.Sid) {
		return
	}
	h.mu.Lock()
	l := h.links[m.Sid]
	h.mu.Unlock()
	switch m.T {
	case "x":
		if l != nil && m.R != l.role {
			l.open(m)
		}
	case "hi":
		if l == nil || l.role != "caller" || l.isReady() || !reHex32.MatchString(m.Nb) {
			return
		}
		if id, err := deriveID(m.Pub); err != nil || id != l.peerID {
			return
		}
		h.mu.Lock()
		ok := !l.ready && !l.closed && l.setKeys(m.Pub, l.na, m.Nb) == nil
		if ok {
			l.timer.Stop()
		}
		h.mu.Unlock()
		if ok {
			h.post(func() { l.onReady() })
		}
	case "hello":
		h.hello(m)
	}
}

func (h *hub) hello(m wireMsg) {
	if !reID.MatchString(m.From) || !reHex32.MatchString(m.Na) || len(m.Pub) > 60 {
		return
	}
	now := time.Now()
	h.mu.Lock()
	recent := h.hellos[:0]
	for _, t := range h.hellos {
		if now.Sub(t) < 10*time.Second {
			recent = append(recent, t)
		}
	}
	h.hellos = recent
	if h.links[m.Sid] != nil || h.pending[m.Sid] || len(h.links) >= maxLinks || len(h.hellos) >= 20 {
		h.mu.Unlock()
		return
	}
	h.hellos = append(h.hellos, now)
	h.pending[m.Sid] = true
	h.mu.Unlock()
	id, err := deriveID(m.Pub)
	h.mu.Lock()
	delete(h.pending, m.Sid)
	l := &link{hub: h, sid: m.Sid, role: "callee", peerID: m.From, seen: map[uint32]bool{}}
	nb := randomHex(16)
	if err != nil || id != m.From || l.setKeys(m.Pub, m.Na, nb) != nil {
		h.mu.Unlock()
		return
	}
	h.links[l.sid] = l
	// A caller that never proves it holds its key is dropped
	l.timer = time.AfterFunc(helloTimeout, func() { l.end("timeout") })
	h.mu.Unlock()
	h.post(func() {
		h.onIncoming(l)
		h.send(m.From, wireMsg{T: "hi", Sid: m.Sid, Pub: h.keys.pub, Nb: nb})
	})
}

func (l *link) open(m wireMsg) {
	raw, err := b64.DecodeString(m.Ct)
	if err != nil {
		return
	}
	l.hub.mu.Lock()
	if !l.ready || l.closed || m.N == 0 || l.seen[m.N] {
		l.hub.mu.Unlock()
		return
	}
	data, err := l.rx.Open(nil, nonce(m.N), raw, nil)
	var msg message
	if err != nil || json.Unmarshal(data, &msg) != nil {
		l.hub.mu.Unlock()
		return
	}
	l.seen[m.N] = true
	if l.role == "callee" {
		l.timer.Stop()
	}
	l.hub.mu.Unlock()
	if msg.str("type") == "bye" {
		r := msg.str("reason")
		if r == "" {
			r = "peer"
		}
		l.end(r)
		return
	}
	l.hub.post(func() {
		if l.onMessage != nil {
			l.onMessage(msg)
		}
	})
}
