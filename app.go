package main

import (
	"cmp"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

const (
	version    = "2.12.0"
	askTimeout = 60 * time.Second
	maxClip    = 60000

	supportMail = "bsmsoft8@gmail.com"
)

// defaultServer is set at build time: -ldflags "-X main.defaultServer=wss://..."
var defaultServer string

var stunServers = []any{map[string]any{"urls": []string{"stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"}}}

// window is one native window showing one of the pages in ui/.
type window interface {
	Eval(js string)
	EvalWithGesture(js string)
	Show()
	Close()
	SetFullscreen(on bool)
	Grow(width, height int) // makes the window at least this large
}

type windowOptions struct {
	File, Title   string
	Width, Height int
	Corner        int // 1 is the bottom corner of the screen, 2 the place beside it, and so on
	OnTop, Fixed  bool
	Hidden        bool
	OffScreen     bool   // works without being seen
	Source        string // which screen its browser captures
	OnHide        func()
	KeepOnClose   bool // closing only hides it
	URL           string
	From          string // who is asking, for a phone's notification
	OnClosed      func()
}

// session is one window's work: being asked, being viewed, or viewing.
type session struct {
	kind       string // main, ask, host, view
	win        window
	bus        bus
	token      string
	peerID     string
	name       string
	version    string // of the program on the other side; empty before 2.2
	mode       string // control, voice, video, files, commands
	perms      perms
	link       *link
	grant      string // one-time token to present when dialing
	accepted   bool
	byPerson   bool // accepted by a click, not by password
	checking   bool
	timer      *time.Timer
	clipOn     bool
	files      *receiver
	console    *console
	rec        *os.File // the recording being written
	parent     *session // of a further screen: the session it belongs to
	other      *session // the further screen shown now
	base       screen   // the screen this window captures
	shown      screen   // the screen the visitor sees
	visit      *visit   // its line in the history
	locked     bool     // the visitor locked the input here
	focused    time.Time
	relay      *relay    // the way through the server, once it is needed
	relayToken string    // names that way; both sides have it
	slot       int       // the place of its window among the guests' windows
	input      *injector // what this guest holds down here
	tun        tunnels
	elevate    bool              // Windows is asking here for administrator rights
	give       map[string]string // files this window may read, to send them
	doc        string            // the document this window prints or sends to print
}

type grant struct {
	peerID string
	until  time.Time
	perms  *perms // of a session that goes on; otherwise the usual ones with control
}

// app holds all state. Everything in it is touched only from its own loop.
type app struct {
	jobs      chan func()
	set       *settings
	keys      *keyPair
	ownerKey  ed25519.PrivateKey
	id        string
	sharing   bool // the phone shows its screen to its guests
	hub       *hub
	lan       *lanTransport
	server    atomic.Pointer[serverTransport]
	online    bool
	ice       []any
	why       string               // why the server can't be reached
	absent    map[string]time.Time // devices the server didn't know
	main      *session
	guests    []*session // asking to come in, or connected here
	locker    *session   // whose lock is on the mouse and keyboard here
	drawer    *session   // who drew last on this screen
	views     map[*session]bool
	tabs      map[int]*tab
	lastTab   int
	grants    map[string]grant
	once      string // password for one visitor
	fails     int
	lockUntil time.Time
	input     *injector
	web       *webServer
	downloads string
	quitting  bool
	printing  int  // open print windows
	adding    bool // the printer is being installed
	clips     *clipKeeper
	tokens    sync.Map // window token -> *session
}

func newApp(dataDir, downloads string) (*app, error) {
	a := &app{absent: map[string]time.Time{}, jobs: make(chan func(), 256), views: map[*session]bool{}, tabs: map[int]*tab{}, grants: map[string]grant{}, input: newInjector(newInputBackend()), downloads: downloads}
	a.set = loadSettings(dataDir)
	var err error
	if a.keys, err = a.set.loadKey(); err != nil {
		return nil, err
	}
	if a.id, err = deriveID(a.keys.pub); err != nil {
		return nil, err
	}
	a.loadOwnerKey()
	a.once = newOnce()
	if a.web, err = startWeb(a); err != nil {
		return nil, err
	}
	a.hub = newHub(a.id, a.keys, a.send, a.post)
	a.hub.onIncoming = a.onIncoming
	a.lan = newLanTransport(a.id, a.hub.Receive)
	go func() {
		for f := range a.jobs {
			f()
		}
	}()
	a.post(a.connectServer)
	a.clips = newClipKeeper(func(t string) { a.post(func() { a.copied(t) }) })
	go a.watchLoop()
	go a.watchPrinter()
	return a, nil
}

func (a *app) post(f func()) { a.jobs <- f }

func (a *app) send(to string, m wireMsg) {
	a.lan.Send(to, m)
	if s := a.server.Load(); s != nil {
		s.Send(to, m)
	}
}

func (a *app) connectServer() {
	if s := a.server.Swap(nil); s != nil {
		s.Stop()
	}
	a.online, a.ice, a.why = false, nil, ""
	if u := a.serverURL(); u != "" {
		var t *serverTransport
		t = newServerTransport(u, a.id, a.hub.Receive, func(on bool, ice []any, f *failure) {
			a.post(func() {
				if a.server.Load() == t {
					a.online, a.ice, a.why = on, ice, ""
					if f != nil {
						a.why = f.Why
					}
					a.refresh()
				}
			})
		}, func(id string) {
			a.post(func() {
				if len(a.absent) > 100 {
					clear(a.absent)
				}
				a.absent[id] = time.Now()
			})
		})
		a.server.Store(t)
	}
	a.refresh()
}

func (a *app) serverURL() string {
	if a.set.Server != "" {
		return a.set.Server
	}
	return defaultServer
}

var reLocalHost = regexp.MustCompile(`^(localhost|[\d.]+)(:|/|$)`)

func normalizeServer(t string) (string, error) {
	t = strings.TrimSpace(t)
	if t == "" {
		return "", nil
	}
	if !strings.HasPrefix(t, "ws://") && !strings.HasPrefix(t, "wss://") {
		scheme := "wss://"
		if reLocalHost.MatchString(t) {
			scheme = "ws://"
		}
		t = scheme + strings.TrimPrefix(strings.TrimPrefix(t, "https://"), "http://")
	}
	u, err := url.Parse(t)
	if err != nil || u.Host == "" {
		return "", errors.New("bad address")
	}
	return u.String(), nil
}

func (a *app) deviceName() string {
	if a.set.Name != "" {
		return a.set.Name
	}
	h, _ := os.Hostname()
	return h
}

func (a *app) state() map[string]any {
	return map[string]any{
		"id": a.id, "online": a.online, "why": a.why, "configured": a.serverURL() != "", "name": a.deviceName(),
		"hasPassword": a.set.PasswordHash != "", "perms": a.set.Perms,
		"autostart": a.set.Autostart, "view": a.set.View, "keepAwake": a.set.KeepAwake, "reachable": a.set.reachable(),
		"system": systemState(), "recents": a.set.Recents, "server": a.set.Server, "version": version,
		"license": a.licenseState(), "once": a.once,
		"book": a.set.Book, "history": a.set.History,
	}
}

func (a *app) refresh() {
	a.updateAwake()
	a.updateSharing()
	if a.main != nil {
		a.main.push("state", a.state())
	}
	tip := "BSM Desk – " + a.id
	if in := a.connected(); len(in) == 1 {
		tip = "BSM Desk – الجهاز " + in[0].peerID + " متصل بك"
	} else if len(in) > 1 {
		tip = fmt.Sprintf("BSM Desk – عدد الأجهزة المتصلة بك: %d", len(in))
	}
	shellTooltip(tip)
}

func (s *session) push(event string, data any) {
	if s.win != nil {
		s.bus.push(event, data)
	}
}

// open creates the session's window; its page talks back through its bus.
func (a *app) open(s *session, o windowOptions) {
	s.token = randomHex(24)
	a.tokens.Store(s.token, s)
	o.URL = a.web.url(s.token, o.File)
	closed := o.OnClosed
	o.OnClosed = func() {
		a.post(func() {
			a.tokens.Delete(s.token)
			s.endRecord()
			a.endVisit(s)
			s.win = nil
			a.cleanup(s)
			if closed != nil {
				closed()
			}
		})
	}
	if s.kind == "view" {
		s.win = a.openTab(o)
	} else {
		s.win = openWindow(o)
	}
}

func (a *app) cleanup(s *session) {
	if s.relay != nil {
		s.relay.close()
		s.relay = nil
	}
	s.closeTunnels()
	if s.clipOn {
		s.clipOn = false
		a.clips.share(len(a.clipSessions()) > 0)
	}
	if s.files != nil {
		s.files.abortAll()
	}
	if s.console != nil {
		s.console.stop()
	}
	if s.doc != "" && s.kind != "print" {
		os.Remove(s.doc)
		s.doc = ""
	}
}

func (a *app) showMain() {
	if a.main != nil && a.main.win != nil {
		a.main.win.Show()
		return
	}
	a.main = &session{kind: "main"}
	a.open(a.main, windowOptions{File: "main.html", Title: "BSM Desk", Width: 980, Height: 800, KeepOnClose: true,
		OnHide: func() { a.post(a.closeTabs) }, OnClosed: a.closeTabs})
}

func (a *app) quit() {
	a.quitting = true
	for _, s := range slices.Clone(a.guests) {
		s.link.Close("ended")
	}
	for s := range a.views {
		if s.link != nil {
			s.link.Close("ended")
		}
	}
	time.Sleep(200 * time.Millisecond) // let the goodbyes leave
}

// ---------- this computer is being contacted ----------

const (
	maxGuests = 10 // connected at the same time
	maxAsking = 3  // requests on the screen at the same time
)

// guest is the session of a link, once it is asking or connected.
func (a *app) guest(l *link) *session {
	for _, s := range a.guests {
		if s.link == l {
			return s
		}
	}
	return nil
}

// present tells whether this guest is still here and was let in.
func (a *app) present(s *session) bool { return s.accepted && slices.Contains(a.guests, s) }

func (a *app) connected() (in []*session) {
	for _, s := range a.guests {
		if s.accepted {
			in = append(in, s)
		}
	}
	return
}

// room tells whether this device may come in, or ask to, beside those already here.
func (a *app) room(l *link, asking bool) bool {
	in, ask := 0, 0
	for _, s := range a.guests {
		switch {
		case s.peerID == l.peerID: // the same device again takes its old place
		case s.accepted:
			in++
		default:
			ask++
		}
	}
	return in < maxGuests && (!asking || ask < maxAsking)
}

// arrive puts a session among the guests, in place of an earlier one of the same device.
func (a *app) arrive(s *session) {
	for _, old := range slices.Clone(a.guests) {
		if old.link == s.link {
			a.guests = slices.DeleteFunc(a.guests, func(x *session) bool { return x == old })
			s.slot = old.slot
		} else if old.peerID == s.peerID {
			old.link.Close("ended")
		}
	}
	if s.slot == 0 {
		for s.slot = 1; slices.ContainsFunc(a.guests, func(x *session) bool { return x.slot == s.slot }); s.slot++ {
		}
	}
	a.guests = append(a.guests, s)
}

func (a *app) onIncoming(l *link) {
	// Callers that never get in don't stay connected
	idle := time.AfterFunc(2*time.Minute, func() {
		a.post(func() {
			if a.guest(l) == nil {
				l.Close("idle")
			}
		})
	})
	checking := false
	l.onMessage = func(m message) {
		if m.str("type") == "connect" {
			// While the request is shown here, a password may still come and opens at once
			shown := a.guest(l)
			if !checking && (shown == nil || !shown.accepted && m.str("password") != "") {
				a.onConnect(l, m, &checking)
			}
		} else if s := a.guest(l); s != nil && s.accepted {
			s.push("signal", m)
		}
	}
	l.onClose = func(string) {
		idle.Stop()
		if s := a.guest(l); s != nil {
			a.endGuest(s)
		}
	}
}

func clip(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}

var modes = map[string]bool{"control": true, "voice": true, "video": true, "files": true, "commands": true}

// within leaves only what this kind of session can use.
func (p perms) within(mode string) perms {
	screen := mode == "control"
	here := screen && !phone // what a phone doesn't have
	return perms{Control: p.Control && screen, Clipboard: p.Clipboard && screen, Files: p.Files, Commands: p.Commands && mode == "commands",
		Sound: p.Sound && here, Record: p.Record && screen, Restart: p.Restart && here, Lock: p.Lock && p.Control && here, Camera: p.Camera, Tunnel: p.Tunnel && here,
		Browse: p.Browse && p.Files && (screen || mode == "files") && !phone}
}

func (a *app) onConnect(l *link, m message, checking *bool) {
	reply := func(st string) { l.Send(message{"type": "status", "status": st}) }
	shown := a.guest(l) // the same request, waiting for an answer here
	if !a.room(l, shown == nil && m.str("password") == "" && m.str("token") == "") {
		reply("busy")
		return
	}
	s := &session{link: l, peerID: l.peerID, version: clip(m.str("version"), 20), name: clip(m.str("name"), 60), mode: m.str("mode"), perms: a.set.Perms}
	if m["relay"] == true {
		s.relayToken = randomHex(24)
	}
	if !modes[s.mode] {
		s.mode = "control"
	}
	if phone && s.mode == "commands" {
		l.Send(message{"type": "status", "status": "denied", "why": "phone"})
		return
	}
	s.perms = s.perms.within(s.mode)
	if s.mode == "commands" && !s.perms.Commands && m.str("password") != "" {
		delete(m, "password") // the password alone doesn't open commands, so the owner is asked
	}
	if g, ok := a.grants[m.str("token")]; ok && g.peerID == l.peerID && time.Now().Before(g.until) {
		delete(a.grants, m.str("token"))
		s.mode = "control"
		s.perms = a.set.Perms.within(s.mode)
		s.perms.Control = true
		if g.perms != nil {
			s.perms = g.perms.within(s.mode)
		}
		a.accept(s)
		return
	}
	pw := clip(m.str("password"), 200)
	if pw == "" {
		if shown != nil {
			s.link.Send(message{"type": "status", "status": "waiting", "password": !phone})
		} else if a.room(l, true) { // a token or a password that didn't count
			a.ask(s)
		} else {
			reply("busy")
		}
		return
	}
	if time.Now().Before(a.lockUntil) {
		reply("locked")
		return
	}
	// Counted before the slow check, so parallel guesses can't slip through
	if a.fails++; a.fails >= 5 {
		a.fails, a.lockUntil = 0, time.Now().Add(5*time.Minute)
	}
	*checking = true
	stored, once := a.set.PasswordHash, a.isOnce(pw)
	go func() {
		ok := once || checkPassword(pw, stored)
		a.post(func() {
			*checking = false
			shown := a.guest(l) // it may have been answered meanwhile
			switch {
			case !ok:
				reply("badpass")
			case l.isClosed():
			case shown != nil && shown.accepted:
			case !a.room(l, false):
				reply("busy")
			default:
				if once {
					a.once = newOnce()
				}
				a.fails, a.lockUntil = 0, time.Time{}
				if shown != nil { // the question on the screen has its answer
					s.win, s.timer = shown.win, shown.timer
					shown.accepted = true
				}
				a.accept(s)
			}
		})
	}()
}

func (a *app) ask(s *session) {
	s.kind = "ask"
	a.arrive(s)
	decline := func() {
		if !s.accepted && slices.Contains(a.guests, s) {
			s.link.Send(message{"type": "status", "status": "denied"})
			s.link.Close("denied")
		}
	}
	s.timer = time.AfterFunc(askTimeout, func() { a.post(decline) })
	a.open(s, windowOptions{File: "ask.html", Title: "طلب اتصال", From: strings.TrimSpace(s.name + " " + s.peerID), Width: 440, Height: 560, Corner: s.slot, OnTop: true, Fixed: true, OnClosed: decline})
	s.link.Send(message{"type": "status", "status": "waiting", "password": !phone}) // a password is taken meanwhile
	a.refresh()
}

func (a *app) accept(s *session) {
	if s.timer != nil {
		s.timer.Stop()
	}
	askWin := s.win
	h := &session{kind: "host", link: s.link, peerID: s.peerID, name: s.name, version: s.version, mode: s.mode, perms: s.perms, accepted: true, byPerson: s.byPerson, relayToken: s.relayToken,
		input: newInjector(a.input.backend), focused: time.Now()}
	s.accepted = true
	a.arrive(h)
	if askWin != nil {
		askWin.Close()
	}
	title := "الجهاز " + s.peerID + " متصل بك"
	// Always visible while someone is connected; closing it ends the session.
	a.open(h, windowOptions{File: "host.html", Title: title, Width: 370, Height: 600, Corner: h.slot, OnTop: true, OnClosed: func() { h.link.Close("ended") }})
	h.link.Send(message{"type": "status", "status": "accepted", "name": a.deviceName(), "perms": h.perms, "version": version, "macs": adapters(), "relay": h.relayToken})
	a.beginVisit(h, true)
	if h.mode == "control" {
		go a.watchCursor(h)
	}
	a.refresh()
}

func (a *app) endGuest(s *session) {
	a.guests = slices.DeleteFunc(a.guests, func(x *session) bool { return x == s })
	if s.timer != nil {
		s.timer.Stop()
	}
	if s.accepted {
		a.setLock(s, false)
		s.input.releaseAll()
		a.closeScreen(s)
		a.wipe(s)
		a.endVisit(s)
	}
	a.cleanup(s)
	if s.win != nil {
		s.win.Close()
	}
	a.refresh()
}

// wipe takes this guest's drawing off the screen.
func (a *app) wipe(s *session) {
	if a.drawer == s {
		a.drawer = nil
		clearDrawing()
	}
}

// ---------- this computer contacts another ----------

func (a *app) connectTo(peerID, mode, token string) string {
	if !reID.MatchString(peerID) {
		return "رقم الجهاز مكوّن من 9 أرقام"
	}
	if peerID == a.id {
		return "هذا رقم جهازك أنت. أدخل رقم الجهاز الآخر"
	}
	for s := range a.views {
		if s.peerID != peerID || s.win == nil {
			continue
		}
		if s.link != nil && s.link.isClosed() {
			s.win.Close()
		} else if s.mode != mode {
			// Another kind of session: end this one, as the other side takes one at a time
			s.win.Close()
			time.AfterFunc(900*time.Millisecond, func() { a.post(func() { a.connectTo(peerID, mode, token) }) })
			return ""
		} else {
			s.win.Show()
			return ""
		}
	}
	if a.full(peerID) {
		return limitText(a.maxSessions())
	}
	s := &session{kind: "view", peerID: peerID, mode: mode, grant: token, focused: time.Now()}
	a.views[s] = true
	o := windowOptions{File: "view.html", Title: a.nameOf(peerID)}
	if mode == "control" {
		o.Width, o.Height = 1180, 800
	}
	o.OnClosed = func() {
		delete(a.views, s)
		if s.link != nil {
			s.link.Close("ended")
		}
	}
	a.open(s, o)
	return ""
}

// nameOf is what a device is called here, or its number.
func (a *app) nameOf(peerID string) string {
	if c := a.inBook(peerID); c != nil && c.Name != "" {
		return c.Name
	}
	for _, r := range a.set.Recents {
		if r.ID == peerID {
			return cmp.Or(r.Label, r.Name, peerID)
		}
	}
	return peerID
}

func (a *app) dial(s *session, password string) {
	send := func() {
		m := message{"type": "connect", "name": a.deviceName(), "mode": s.mode, "version": version, "relay": true}
		if password != "" {
			m["password"] = password
		}
		if s.grant != "" {
			m["token"] = s.grant
			s.grant = ""
		}
		s.link.Send(m)
	}
	if s.link != nil && !s.link.isClosed() {
		if s.link.isReady() {
			send()
		}
		return
	}
	if a.full(s.peerID) {
		s.push("signal", message{"type": "closed", "reason": "limit"})
		return
	}
	l := a.hub.Dial(s.peerID)
	s.link = l
	l.onReady = send
	l.onMessage = func(m message) {
		if m.str("type") == "status" && m.str("status") == "accepted" {
			s.accepted = true
			if t := m.str("relay"); reRelay.MatchString(t) {
				s.relayToken = t
			}
			list := []recent{{ID: s.peerID, Name: clip(m.str("name"), 60)}}
			if macs, ok := m["macs"].([]any); ok {
				for _, v := range macs {
					if t, _ := v.(string); magicPacket(t) != nil && len(list[0].MACs) < 4 {
						list[0].MACs = append(list[0].MACs, t)
					}
				}
			}
			for _, r := range a.set.Recents {
				if r.ID == s.peerID {
					list[0].Label = r.Label
				} else if len(list) < 12 {
					list = append(list, r)
				}
			}
			a.set.Recents = list
			a.set.save()
			a.refresh()
			if t, ok := s.win.(*tab); ok {
				t.Rename(a.nameOf(s.peerID))
			}
			a.beginVisit(s, false)
		}
		s.push("signal", m)
	}
	l.onClose = func(reason string) {
		s.accepted = false
		a.endVisit(s)
		a.cleanup(s)
		if reason == "switch" && s.win != nil {
			s.win.Close()
			return
		}
		if reason == "offline" { // nobody answered; say what is known about it
			if a.serverURL() != "" && !a.online {
				reason = "noserver"
			} else if time.Since(a.absent[s.peerID]) < 20*time.Second {
				reason = "absent"
			}
		}
		s.push("signal", message{"type": "closed", "reason": reason})
	}
}

// ---------- calls from the pages ----------

func (s *session) allowed(what func(perms) bool) bool {
	return s.accepted && (s.kind == "view" || what(s.perms))
}

func canFiles(p perms) bool { return p.Files }
func canClip(p perms) bool  { return p.Clipboard }

type args []json.RawMessage

func (x args) get(i int, v any) {
	if i < len(x) {
		json.Unmarshal(x[i], v)
	}
}
func (x args) str(i int) (s string) { x.get(i, &s); return }

type handler struct {
	kinds string
	fn    func(a *app, s *session, x args) (any, error)
}

var errNotAllowed = errors.New("not allowed")

func (a *app) dispatch(s *session, raw []byte, reply func(any)) {
	var c struct {
		ID   int    `json:"id"`
		Name string `json:"name"`
		Args args   `json:"args"`
	}
	if json.Unmarshal(raw, &c) != nil || s.win == nil {
		return
	}
	h, ok := handlers[c.Name]
	var v any
	err := errNotAllowed
	if ok && strings.Contains(h.kinds, s.kind) {
		v, err = h.fn(a, s, c.Args)
	}
	if c.ID == 0 {
		return
	}
	if err != nil {
		reply(map[string]any{"r": c.ID, "ok": false, "v": err.Error()})
	} else {
		reply(map[string]any{"r": c.ID, "ok": true, "v": v})
	}
}

var handlers map[string]handler

func init() {
	handlers = map[string]handler{
		"main:state": {"main", func(a *app, s *session, x args) (any, error) { return a.state(), nil }},
		"main:connect": {"main", func(a *app, s *session, x args) (any, error) {
			mode := x.str(1)
			if !modes[mode] {
				mode = "control"
			}
			return a.connectTo(x.str(0), mode, ""), nil
		}},
		"main:license": {"main", func(a *app, s *session, x args) (any, error) {
			code := strings.Join(strings.Fields(x.str(0)), "")
			if _, problem := readLicense(code, a.id); problem != "" {
				return problem, nil
			}
			a.set.License = code
			a.set.save()
			a.refresh()
			return "", nil
		}},
		"main:issue": {"main", func(a *app, s *session, x args) (any, error) {
			var n int
			x.get(2, &n)
			code, problem := a.issue(x.str(0), x.str(1), n)
			return map[string]string{"code": code, "problem": problem}, nil
		}},
		"main:book": {"main", func(a *app, s *session, x args) (any, error) {
			var c contact
			x.get(0, &c)
			return a.saveContact(c), nil
		}},
		"main:unbook": {"main", func(a *app, s *session, x args) (any, error) { a.removeContact(x.str(0)); return nil, nil }},
		"main:clear-history": {"main", func(a *app, s *session, x args) (any, error) {
			a.set.History = nil
			a.set.save()
			a.refresh()
			return nil, nil
		}},
		"session:star": {"view", func(a *app, s *session, x args) (any, error) {
			if a.inBook(s.peerID) != nil {
				a.removeContact(s.peerID)
				return false, nil
			}
			name := a.nameOf(s.peerID)
			if name == s.peerID {
				name = ""
			}
			a.saveContact(contact{ID: s.peerID, Name: name})
			return true, nil
		}},
		"main:once": {"main", func(a *app, s *session, x args) (any, error) { a.once = newOnce(); a.refresh(); return nil, nil }},
		"main:mail": {"main", func(a *app, s *session, x args) (any, error) { return nil, openMail(supportMail) }},
		"main:logs": {"main", func(a *app, s *session, x args) (any, error) { return nil, openFolder(filepath.Dir(a.set.file)) }},
		"main:copy": {"main", func(a *app, s *session, x args) (any, error) { a.clips.write(x.str(0)); return nil, nil }},
		"main:paste": {"main", func(a *app, s *session, x args) (any, error) {
			t, _ := a.clips.read()
			return clip(t, 60), nil
		}},
		"main:folder": {"main", func(a *app, s *session, x args) (any, error) {
			if err := os.MkdirAll(a.filesDir(), 0o755); err != nil {
				return nil, err
			}
			return nil, openFolder(a.filesDir())
		}},
		"main:rename": {"main", func(a *app, s *session, x args) (any, error) {
			for i := range a.set.Recents {
				if a.set.Recents[i].ID == x.str(0) {
					a.set.Recents[i].Label = clip(strings.TrimSpace(x.str(1)), 60)
				}
			}
			if c := a.inBook(x.str(0)); c != nil {
				c.Name = clip(strings.TrimSpace(x.str(1)), 60)
			}
			a.set.save()
			a.refresh()
			return nil, nil
		}},
		"main:install": {"main", func(a *app, s *session, x args) (any, error) {
			if err := installSelf(); err != nil {
				log.Print("install: ", err)
				return "تعذّر التثبيت: " + err.Error(), nil
			}
			a.set.Autostart = true
			a.set.save()
			a.refresh()
			if !isInstalled() {
				if err := startInstalled(); err != nil { // it takes over from this copy
					return "تم التثبيت. افتح البرنامج من أيقونته على سطح المكتب.", nil
				}
			}
			return "", nil
		}},
		"main:admin": {"main", func(a *app, s *session, x args) (any, error) { go runElevated("-replace"); return nil, nil }},
		"main:printer": {"main", func(a *app, s *session, x args) (any, error) {
			a.installPrinter()
			return nil, nil
		}},
		"session:printer": {"view", func(a *app, s *session, x args) (any, error) {
			if a.main != nil {
				a.main.push("printer-show", nil)
			}
			return nil, nil
		}},
		"main:forget": {"main", func(a *app, s *session, x args) (any, error) {
			list := []recent{}
			for _, r := range a.set.Recents {
				if r.ID != x.str(0) {
					list = append(list, r)
				}
			}
			a.set.Recents = list
			a.set.save()
			a.refresh()
			return nil, nil
		}},
		"main:password": {"main", func(a *app, s *session, x args) (any, error) {
			pw := x.str(0)
			if pw != "" && utf8.RuneCountInString(pw) < 8 {
				return "كلمة المرور يجب ألا تقل عن 8 أحرف", nil
			}
			a.set.PasswordHash = ""
			if pw != "" {
				a.set.PasswordHash = hashPassword(clip(pw, 200))
			}
			a.set.save()
			a.refresh()
			return "", nil
		}},
		"main:set": {"main", func(a *app, s *session, x args) (any, error) {
			var p struct {
				Name      *string
				Perms     *perms
				Autostart *bool
				KeepAwake *bool
				Reachable *bool
				View      *string
			}
			x.get(0, &p)
			if p.Name != nil {
				a.set.Name = clip(strings.TrimSpace(*p.Name), 60)
			}
			if p.Perms != nil {
				a.set.Perms = *p.Perms
			}
			if p.Reachable != nil {
				a.set.Reachable = p.Reachable
				setReachable(*p.Reachable)
			}
			if p.KeepAwake != nil {
				a.set.KeepAwake = *p.KeepAwake
			}
			if p.View != nil {
				a.set.View = clip(*p.View, 10)
			}
			if p.Autostart != nil && setAutostart(*p.Autostart) == nil {
				a.set.Autostart = *p.Autostart
			}
			a.set.save()
			a.refresh()
			return nil, nil
		}},
		"main:server": {"main", func(a *app, s *session, x args) (any, error) {
			u, err := normalizeServer(x.str(0))
			if err != nil {
				return "عنوان الخادم غير صحيح", nil
			}
			a.set.Server = u
			a.set.save()
			a.connectServer()
			return "", nil
		}},

		"ask:info": {"ask", func(a *app, s *session, x args) (any, error) {
			return map[string]any{"peerId": s.peerID, "name": s.name, "mode": s.mode, "perms": s.perms, "seconds": int(askTimeout.Seconds()), "elevated": elevated()}, nil
		}},
		"ask:answer": {"ask", func(a *app, s *session, x args) (any, error) {
			if s.accepted || !slices.Contains(a.guests, s) {
				return nil, nil
			}
			var p *perms
			x.get(0, &p)
			if p != nil && !a.room(s.link, false) {
				s.link.Send(message{"type": "status", "status": "busy"})
				p = nil
			}
			if p == nil {
				s.win.Close()
				return nil, nil
			}
			p.Commands = true // agreeing to a commands request is agreeing to commands
			s.perms, s.byPerson = p.within(s.mode), true
			a.accept(s)
			return nil, nil
		}},

		"session:info": {"host view", func(a *app, s *session, x args) (any, error) {
			ice := append(append([]any{}, stunServers...), a.ice...)
			return map[string]any{"peerId": s.peerID, "name": s.name, "perms": s.perms, "ice": ice, "mode": s.mode, "hasToken": s.grant != "", "byPerson": s.byPerson, "peerVersion": s.version, "version": version, "admin": elevated(), "starred": a.inBook(s.peerID) != nil, "canWake": s.kind == "view" && len(a.macsOf(s.peerID)) > 0}, nil
		}},
		"session:signal": {"host view", func(a *app, s *session, x args) (any, error) {
			var m message
			x.get(0, &m)
			if t := m.str("type"); (t == "sdp" || t == "ice") && s.link != nil {
				s.link.Send(m)
			}
			return nil, nil
		}},
		"session:relay": {"host view screen", func(a *app, s *session, x args) (any, error) {
			if s.kind == "screen" {
				return a.relayFor(s.parent, 1)
			}
			var ch byte
			x.get(0, &ch)
			return a.relayFor(s, min(ch, 1))
		}},
		"main:retry":   {"main", func(a *app, s *session, x args) (any, error) { a.connectServer(); return nil, nil }},
		"session:dial": {"view", func(a *app, s *session, x args) (any, error) { a.dial(s, x.str(0)); return nil, nil }},
		"session:end":  {"host view", func(a *app, s *session, x args) (any, error) { s.win.Close(); return nil, nil }},
		"tab:close": {"main", func(a *app, s *session, x args) (any, error) {
			var id int
			x.get(0, &id)
			if t := a.tabs[id]; t != nil {
				t.Close()
			}
			return nil, nil
		}},
		"session:attention": {"view", func(a *app, s *session, x args) (any, error) {
			if t, ok := s.win.(*tab); ok {
				a.main.push("tab-mark", t.id)
			}
			return nil, nil
		}},
		"phone:keyboard": {"view", func(a *app, s *session, x args) (any, error) { showKeyboard(); return nil, nil }},
		"phone:open":     {"main ask host", func(a *app, s *session, x args) (any, error) { phoneOpen(x.str(0)); return nil, nil }},
		"phone:state":    {"ask host", func(a *app, s *session, x args) (any, error) { return systemState(), nil }},
		"host:nav": {"host", func(a *app, s *session, x args) (any, error) {
			if !phone || !a.present(s) || !s.perms.Control || !navPlaces[x.str(0)] {
				return nil, errNotAllowed
			}
			phoneNav(x.str(0))
			return nil, nil
		}},
		"session:focus": {"view", func(a *app, s *session, x args) (any, error) { s.focused = time.Now(); return nil, nil }},
		"session:wake":  {"view", func(a *app, s *session, x args) (any, error) { go wake(a.macsOf(s.peerID)); return nil, nil }},
		"session:hangup": {"view", func(a *app, s *session, x args) (any, error) {
			if s.link != nil {
				s.link.Close("ended")
			}
			return nil, nil
		}},
		"session:fullscreen": {"view", func(a *app, s *session, x args) (any, error) {
			var on bool
			x.get(0, &on)
			s.win.SetFullscreen(on)
			return nil, nil
		}},
		"session:clip-start": {"host view", func(a *app, s *session, x args) (any, error) {
			if s.clipOn = s.accepted; s.clipOn {
				a.clips.share(true)
			}
			return nil, nil
		}},
		"session:clip-set": {"host view", func(a *app, s *session, x args) (any, error) {
			t := x.str(0)
			if !s.allowed(canClip) || t == "" || len(t) > maxClip {
				return nil, nil
			}
			a.clips.write(t)
			return nil, nil
		}},

		"host:capture": {"host", func(a *app, s *session, x args) (any, error) {
			if !a.present(s) || s.mode != "control" {
				return nil, errNotAllowed
			}
			if phone && a.sharing { // for another guest already
				s.push("shared", true)
				return nil, nil
			}
			if phone {
				shareScreen(true)
				return nil, nil
			}
			// Capturing needs a user gesture; access was already granted at this computer
			s.win.EvalWithGesture("window.startCapture()")
			return nil, nil
		}},
		"session:log": {"host view", func(a *app, s *session, x args) (any, error) {
			log.Print(s.kind, ": ", clip(x.str(0), 500))
			return nil, nil
		}},
		"host:perms": {"host", func(a *app, s *session, x args) (any, error) {
			var p perms
			x.get(0, &p)
			p.Commands = p.Commands && s.perms.Commands
			s.perms = p.within(s.mode)
			if !p.Control {
				s.input.releaseAll()
			}
			if s.locked && !s.perms.Lock {
				a.setLock(s, false)
			}
			return s.perms, nil
		}},
		"host:input": {"host", func(a *app, s *session, x args) (any, error) {
			if a.present(s) && s.perms.Control {
				var e inputEvent
				x.get(0, &e)
				if e.K == "b" || e.K == "k" {
					s.focused = time.Now()
				}
				a.input.backend.area(s.shown) // each guest may be looking at another screen
				s.input.apply(e)
				if s.input.ignored == 15 { // said once until it works again
					s.push("blocked", nil)
				}
			}
			return nil, nil
		}},

		// Commands: run one at a time, hidden, with this program's rights
		"host:command": {"host", func(a *app, s *session, x args) (any, error) {
			t := x.str(0)
			if !a.present(s) || !s.perms.Commands || len(t) > 4000 {
				return nil, errNotAllowed
			}
			if s.console == nil {
				home, _ := os.UserHomeDir()
				s.console = newConsole(home, func(text string) { s.push("output", text) }, a.post)
			}
			return nil, s.console.run(strings.NewReplacer("\r", "", "\n", "").Replace(t))
		}},
		"host:lock": {"host", func(a *app, s *session, x args) (any, error) {
			var on bool
			x.get(0, &on)
			if !a.present(s) || on && !s.perms.Lock {
				return s.locked, nil
			}
			a.setLock(s, on)
			return s.locked, nil
		}},
		// Which screen is being captured, as the browser names it
		"capture:source": {"host screen", func(a *app, s *session, x args) (any, error) {
			var w, h int
			x.get(1, &w)
			x.get(2, &h)
			got := findScreen(screens(), x.str(0), w, h, s.base)
			if s.kind == "host" {
				s.base = got
				a.watchScreen(s, got)
			} else if s.parent.other == s {
				if got.N != s.base.N && got.N != 0 {
					log.Printf("asked for screen %d and got %d", s.base.N, got.N)
				}
				s.base, s.shown = got, got
				a.watchScreen(s.parent, got)
			}
			return nil, nil
		}},
		"host:screen": {"host", func(a *app, s *session, x args) (any, error) {
			var n int
			x.get(0, &n)
			if !a.present(s) {
				return nil, errNotAllowed
			}
			return nil, a.showScreen(s, n)
		}},
		"host:screen-signal": {"host", func(a *app, s *session, x args) (any, error) {
			if s.other != nil {
				var m any
				x.get(0, &m)
				s.other.push("signal", m)
			}
			return nil, nil
		}},
		"screen:info": {"screen", func(a *app, s *session, x args) (any, error) {
			return map[string]any{"ice": append(append([]any{}, stunServers...), a.ice...)}, nil
		}},
		"screen:capture": {"screen", func(a *app, s *session, x args) (any, error) {
			if s.parent.other != s || !s.parent.accepted {
				return nil, errNotAllowed
			}
			s.win.EvalWithGesture("window.startCapture()")
			return nil, nil
		}},
		"screen:signal": {"screen", func(a *app, s *session, x args) (any, error) {
			if s.parent.other == s {
				var m any
				x.get(0, &m)
				s.parent.push("screen-signal", m)
			}
			return nil, nil
		}},
		"screen:end": {"screen", func(a *app, s *session, x args) (any, error) {
			log.Print("screen: ", clip(x.str(0), 300))
			s.win.Close()
			return nil, nil
		}},
		"host:draw": {"host", func(a *app, s *session, x args) (any, error) {
			if !a.present(s) || !s.perms.Control {
				return nil, nil
			}
			var e struct {
				Begin bool
				Clear bool
				X, Y  float64
				Color int
			}
			x.get(0, &e)
			if e.Clear {
				a.drawer = nil
				clearDrawing()
			} else {
				begin := e.Begin || a.drawer != s
				a.drawer = s
				drawLine(s.shown, begin, limit(e.X, 0, 1), limit(e.Y, 0, 1), e.Color&0xffffff)
			}
			return nil, nil
		}},
		"host:restart": {"host", func(a *app, s *session, x args) (any, error) {
			if !a.present(s) || !s.perms.Restart {
				return nil, errNotAllowed
			}
			log.Print("restart asked for by ", s.peerID)
			return nil, restartComputer()
		}},
		"host:signout": {"host", func(a *app, s *session, x args) (any, error) {
			if !a.present(s) || !s.perms.Restart {
				return nil, errNotAllowed
			}
			log.Print("signing out asked for by ", s.peerID)
			return nil, signOut()
		}},
		"host:lockscreen": {"host", func(a *app, s *session, x args) (any, error) {
			if !a.present(s) || !s.perms.Control {
				return nil, errNotAllowed
			}
			return nil, lockScreen()
		}},
		"host:elevate":   {"host", func(a *app, s *session, x args) (any, error) { return a.askElevation(s) }},
		"session:resume": {"view", func(a *app, s *session, x args) (any, error) { s.grant = x.str(0); a.dial(s, ""); return nil, nil }},
		"tunnel:open": {"view", func(a *app, s *session, x args) (any, error) {
			var port, local int
			x.get(1, &port)
			x.get(2, &local)
			return a.openTunnel(s, x.str(0), port, local)
		}},
		"tunnel:close": {"view", func(a *app, s *session, x args) (any, error) {
			var id int
			x.get(0, &id)
			if ln := s.tun.open[id]; ln != nil {
				ln.Close()
				delete(s.tun.open, id)
			}
			return nil, nil
		}},
		"rec:begin": {"view", func(a *app, s *session, x args) (any, error) { return a.beginRecord(s) }},
		"rec:end":   {"view", func(a *app, s *session, x args) (any, error) { s.endRecord(); return nil, nil }},
		"host:output-ok": {"host", func(a *app, s *session, x args) (any, error) {
			if s.console != nil {
				s.console.took()
			}
			return nil, nil
		}},
		"host:command-stop": {"host", func(a *app, s *session, x args) (any, error) {
			if s.console != nil {
				s.console.stop()
			}
			return nil, nil
		}},

		"file:begin": {"host view", func(a *app, s *session, x args) (any, error) {
			if !s.allowed(canFiles) {
				return nil, errNotAllowed
			}
			to := x.str(3)
			if to != "" && (s.kind != "host" || !s.allowed(canBrowse) || !filepath.IsAbs(to)) {
				return nil, errNotAllowed
			}
			if s.files == nil {
				s.files = &receiver{dir: a.filesDir(), open: map[string]*inFile{}}
			}
			size := int64(-1)
			x.get(2, &size)
			name, err := s.files.begin(x.str(0), x.str(1), size, to)
			if err != nil {
				log.Print("receiving a file: ", err)
			}
			return name, err
		}},
		"host:list": {"host", func(a *app, s *session, x args) (any, error) {
			if !a.present(s) || !s.allowed(canBrowse) {
				return nil, errNotAllowed
			}
			return listFolder(x.str(0))
		}},
		"host:give": {"host", func(a *app, s *session, x args) (any, error) {
			if !a.present(s) || !s.allowed(canBrowse) {
				return nil, errNotAllowed
			}
			return s.giveFile(x.str(0))
		}},
		"file:end": {"host view", func(a *app, s *session, x args) (any, error) {
			if s.files == nil {
				return nil, errNotAllowed
			}
			return s.files.end(x.str(0))
		}},
		"file:abort": {"host view", func(a *app, s *session, x args) (any, error) {
			if s.files != nil {
				s.files.abort(x.str(0))
			}
			return nil, nil
		}},
		"file:print": {"host view", func(a *app, s *session, x args) (any, error) {
			if s.files == nil {
				return nil, errNotAllowed
			}
			return nil, a.openPrint(s.files.finished(x.str(0)))
		}},
		"file:folder": {"host view", func(a *app, s *session, x args) (any, error) { return nil, openFolder(a.filesDir()) }},

		// Switching roles: the controlling side hands over a one-time token, the
		// session ends, and the other side connects back with that token.
		"switch:grant": {"view", func(a *app, s *session, x args) (any, error) {
			if !s.accepted || s.mode != "control" {
				return "", nil
			}
			now := time.Now()
			for t, g := range a.grants {
				if now.After(g.until) {
					delete(a.grants, t)
				}
			}
			t := randomHex(24)
			a.grants[t] = grant{peerID: s.peerID, until: now.Add(45 * time.Second)}
			return t, nil
		}},
		"switch:take": {"host", func(a *app, s *session, x args) (any, error) {
			t := x.str(0)
			if !a.present(s) || len(t) != 48 {
				return nil, nil
			}
			s.link.Close("switch")
			time.AfterFunc(600*time.Millisecond, func() { a.post(func() { a.connectTo(s.peerID, "control", t) }) })
			return nil, nil
		}},
	}
}

// setLock locks this computer's own mouse and keyboard, or opens them again.
func (a *app) setLock(s *session, on bool) {
	if on == s.locked || on && a.locker != nil {
		return // one lock at a time; the guest is told that this one didn't close
	}
	if !on {
		s.locked, a.locker = false, nil
		unlockInput(false)
	} else if s.locked = lockInput(func() { a.post(func() { s.locked, a.locker = false, nil; s.push("locked", false) }) }); s.locked {
		a.locker = s
	}
	log.Print("input here locked: ", s.locked)
	s.push("locked", s.locked)
}

// watchCursor tells the other side which shape the pointer has here, and
// whether its first moves, clicks and keys arrived.
func (a *app) watchCursor(h *session) {
	last, told := "", [4]int{}
	for range time.Tick(60 * time.Millisecond) {
		now := a.input.backend.cursor()
		done := make(chan bool)
		a.post(func() {
			live := a.present(h)
			if got := [4]int{min(h.input.moves, 1), min(h.input.clicks, 3), min(h.input.keyed, 1), h.input.ignored / 15}; live && got != told {
				told = got
				h.push("arrived", map[string]any{"moves": h.input.moves, "clicks": h.input.clicks, "keys": h.input.keyed, "ignored": h.input.ignored, "refused": a.input.backend.refused(), "admin": elevated()})
			}
			if live && now != last {
				h.push("cursor", now)
			}
			done <- live
		})
		if !<-done {
			return
		}
		last = now
	}
}

func (a *app) filesDir() string { return filepath.Join(a.downloads, "BSM Desk") }

// clipSessions are the sessions that share copied text now.
func (a *app) clipSessions() (on []*session) {
	for _, s := range a.guests {
		if s.clipOn && s.allowed(canClip) {
			on = append(on, s)
		}
	}
	for s := range a.views {
		if s.clipOn && s.accepted {
			on = append(on, s)
		}
	}
	return
}

func (a *app) copied(t string) {
	for _, s := range a.clipSessions() {
		s.push("clip", t)
	}
}

// watchLoop writes down where the program is stuck if its loop stops answering.
func (a *app) watchLoop() {
	for range time.Tick(3 * time.Second) {
		done := make(chan struct{})
		go a.post(func() { close(done) })
		select {
		case <-done:
			continue
		case <-time.After(5 * time.Second):
		}
		buf := make([]byte, 64<<10)
		log.Printf("the program is stuck:\n%s", buf[:runtime.Stack(buf, true)])
		<-done
		log.Print("the program goes on")
	}
}
