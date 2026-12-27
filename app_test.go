package main

import (
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeNet struct {
	mu   sync.Mutex
	hubs map[string]*hub
	log  []wireMsg
}

func (n *fakeNet) device(t *testing.T, at string) *hub {
	k, err := newKeyPair(nil)
	if err != nil {
		t.Fatal(err)
	}
	id, _ := deriveID(k.pub)
	if at == "" {
		at = id
	}
	jobs := make(chan func(), 100)
	go func() {
		for f := range jobs {
			f()
		}
	}()
	h := newHub(id, k, func(to string, m wireMsg) {
		n.mu.Lock()
		n.log = append(n.log, m)
		dst := n.hubs[to]
		n.mu.Unlock()
		if dst != nil {
			go dst.Receive(m)
			go dst.Receive(m) // two transports deliver everything twice
		}
	}, func(f func()) { jobs <- f })
	n.hubs[at] = h
	return h
}

func TestLink(t *testing.T) {
	n := &fakeNet{hubs: map[string]*hub{}}
	a, b := n.device(t, ""), n.device(t, "")
	got := make(chan message, 10)
	incoming := make(chan *link, 10)
	b.onIncoming = func(l *link) {
		incoming <- l
		l.onMessage = func(m message) { got <- m; l.Send(message{"type": "status"}) }
	}
	answer := make(chan message, 10)
	closed := make(chan string, 2)
	a.post(func() {
		l := a.Dial(b.id)
		l.onReady = func() { l.Send(message{"type": "connect", "password": "secret-pw"}) }
		l.onMessage = func(m message) { answer <- m }
		l.onClose = func(r string) { closed <- r }
	})
	select {
	case m := <-answer:
		if m.str("type") != "status" {
			t.Fatal(m)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no answer")
	}
	if (<-got).str("password") != "secret-pw" {
		t.Fatal("wrong message")
	}
	n.mu.Lock()
	var sealed wireMsg
	for _, m := range n.log {
		if strings.Contains(m.Ct, "secret") {
			t.Fatal("not encrypted")
		}
		if m.T == "x" && m.R == "caller" {
			sealed = m
		}
	}
	n.mu.Unlock()
	b.Receive(sealed)
	sealed.N = 99
	b.Receive(sealed)
	(<-incoming).Close("bye")
	if r := <-closed; r != "bye" {
		t.Fatal(r)
	}
	time.Sleep(50 * time.Millisecond)
	if len(got) != 0 || len(incoming) != 0 {
		t.Fatal("a repeated or forged message got through")
	}
}

func TestImpostor(t *testing.T) {
	n := &fakeNet{hubs: map[string]*hub{}}
	a := n.device(t, "")
	n.device(t, "123456789").onIncoming = func(*link) {}
	a.post(func() {
		l := a.Dial("123456789")
		l.onReady = func() { t.Error("accepted an impostor") }
	})
	time.Sleep(400 * time.Millisecond)
}

func TestLan(t *testing.T) {
	got := make(chan wireMsg, 10)
	a := newLanTransport("111111111", func(m wireMsg) { got <- m })
	b := newLanTransport("222222222", func(m wireMsg) { got <- m })
	a.Send("222222222", wireMsg{T: "hello", Sid: "s", Ct: strings.Repeat("x", 9000)})
	for _, back := range []bool{false, true} {
		if back {
			b.Send("111111111", wireMsg{T: "hi", Sid: "s"})
		}
		select {
		case m := <-got:
			if !back && len(m.Ct) != 9000 {
				t.Fatal("damaged")
			}
		case <-time.After(3 * time.Second):
			t.Fatal("lost", back)
		}
	}
	time.Sleep(600 * time.Millisecond)
	if len(got) != 0 {
		t.Fatal("repeats delivered")
	}
}

func TestPassword(t *testing.T) {
	h := hashPassword("كلمة سر طويلة")
	if !checkPassword("كلمة سر طويلة", h) || checkPassword("x", h) || checkPassword("", "") {
		t.Fatal()
	}
}

func TestFiles(t *testing.T) {
	for in, want := range map[string]string{"../../evil.exe": "evil.exe", `..\..\x.txt`: "x.txt", "con.txt": "file_con.txt", "..": "file_", "تقرير.pdf": "تقرير.pdf"} {
		if got := safeName(in); got != want {
			t.Errorf("%q: %q", in, got)
		}
	}
	r := &receiver{dir: t.TempDir(), open: map[string]*inFile{}}
	for _, id := range []string{"1", "2"} {
		r.begin(id, "a.txt", 3, "")
		r.write(id, strings.NewReader("abc"))
		if _, err := r.end(id); err != nil {
			t.Fatal(err)
		}
	}
	r.begin("3", "b.txt", 3, "")
	if _, err := r.write("3", strings.NewReader("abcd")); err == nil {
		t.Fatal("too long accepted")
	}
	r.begin("4", "c.txt", 3, "")
	if _, err := r.end("4"); err == nil {
		t.Fatal("short accepted")
	}
	list, _ := os.ReadDir(r.dir)
	if len(list) != 2 || list[0].Name() != "a (1).txt" {
		t.Fatal(list)
	}
}

func TestSettingsKeepNumber(t *testing.T) {
	dir := t.TempDir()
	k1, _ := loadSettings(dir).loadKey()
	k2, _ := loadSettings(dir).loadKey()
	if k1.pub != k2.pub {
		t.Fatal("number changed")
	}
}
