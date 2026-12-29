package main

// The Android shell. The app's Java side (android/Main.java) owns the web views
// and everything else of the system; the two talk in JSON over next and post.

/*
#cgo LDFLAGS: -llog
#include <jni.h>
#include <stdlib.h>
#include <android/log.h>
static jsize blen(JNIEnv *e, jbyteArray a) { return (*e)->GetArrayLength(e, a); }
static void bget(JNIEnv *e, jbyteArray a, jsize n, void *to) { (*e)->GetByteArrayRegion(e, a, 0, n, to); }
static jbyteArray bnew(JNIEnv *e, const void *from, jsize n) {
	jbyteArray a = (*e)->NewByteArray(e, n);
	if (a) (*e)->SetByteArrayRegion(e, a, 0, n, from);
	return a;
}
static void say(const char *s) { __android_log_write(ANDROID_LOG_INFO, "BSMDesk", s); }
*/
import "C"

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"
)

var (
	outbox  = make(chan []byte, 4096)
	winMu   sync.Mutex
	windows = map[int]*phoneWindow{}
	lastWin int
	theApp  *app
	dataDir string
)

func emit(v map[string]any) {
	data, _ := json.Marshal(v)
	outbox <- data
}

func goBytes(env *C.JNIEnv, a C.jbyteArray) []byte {
	n := C.blen(env, a)
	if n == 0 {
		return nil
	}
	b := make([]byte, int(n))
	C.bget(env, a, n, unsafe.Pointer(&b[0]))
	return b
}

type logcat struct{}

func (logcat) Write(b []byte) (int, error) {
	s := C.CString(string(b))
	C.say(s)
	C.free(unsafe.Pointer(s))
	return len(b), nil
}

//export Java_com_bsmsoft_desk_Core_start
func Java_com_bsmsoft_desk_Core_start(env *C.JNIEnv, _ C.jclass, config C.jbyteArray) {
	var c struct{ Dir, Downloads, Name, Zone string }
	json.Unmarshal(goBytes(env, config), &c)
	if z, err := time.LoadLocation(c.Zone); err == nil {
		time.Local = z
	}
	dataDir = c.Dir
	os.MkdirAll(dataDir, 0o700)
	out := io.Writer(logcat{})
	name := logFile()
	if st, err := os.Stat(name); err == nil && st.Size() > 1<<20 {
		os.Rename(name, name+".old")
	}
	if f, err := os.OpenFile(name, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
		out = io.MultiWriter(f, out)
	}
	log.SetOutput(out)
	log.Print("started, version ", version)
	clipboardWrite = func(t string) error { _, err := ask("clip-write", t); return err }
	moreBroadcast = func() []net.IP { ips, _ := broadcasts.Load().([]net.IP); return ips }
	showKeyboard = func() { emit(map[string]any{"op": "keyboard"}) }
	shareScreen = func(on bool) { emit(map[string]any{"op": "share", "on": on}) }
	phoneNav = func(where string) { emit(map[string]any{"op": "nav", "text": where}) }
	phoneOpen = func(what string) { emit(map[string]any{"op": "settings", "text": what}) }
	setReachable = func(on bool) { emit(map[string]any{"op": "reachable", "on": on}) }
	touchReady = touching.Load
	set := loadSettings(dataDir)
	if set.Name == "" {
		set.Name = c.Name
		set.save()
	}
	var err error
	if theApp, err = newApp(dataDir, c.Downloads); err != nil {
		log.Print("start: ", err)
		emit(map[string]any{"op": "fatal", "text": err.Error()})
		return
	}
	setReachable(set.reachable())
	theApp.post(theApp.showMain)
}

// picture takes a new picture of the screen, a JPEG.
//
//export Java_com_bsmsoft_desk_Core_picture
func Java_com_bsmsoft_desk_Core_picture(env *C.JNIEnv, _ C.jclass, data C.jbyteArray) {
	theScreen.put(goBytes(env, data))
}

// wanted tells whether the last picture was taken.
//
//export Java_com_bsmsoft_desk_Core_wanted
func Java_com_bsmsoft_desk_Core_wanted(*C.JNIEnv, C.jclass) C.jboolean {
	if theScreen.wanted() {
		return 1
	}
	return 0
}

// next waits for what the Java side should do.
//
//export Java_com_bsmsoft_desk_Core_next
func Java_com_bsmsoft_desk_Core_next(env *C.JNIEnv, _ C.jclass) C.jbyteArray {
	b := <-outbox
	return C.bnew(env, unsafe.Pointer(&b[0]), C.jsize(len(b)))
}

//export Java_com_bsmsoft_desk_Core_post
func Java_com_bsmsoft_desk_Core_post(env *C.JNIEnv, _ C.jclass, data C.jbyteArray) {
	var m struct {
		Op    string
		ID    int
		Text  string
		Addrs []string
		On    bool
		Touch bool
		Saver bool
	}
	if json.Unmarshal(goBytes(env, data), &m) != nil {
		return
	}
	switch m.Op {
	case "closed":
		winMu.Lock()
		w := windows[m.ID]
		delete(windows, m.ID)
		winMu.Unlock()
		if w != nil && w.o.OnClosed != nil {
			go w.o.OnClosed()
		}
	case "clip-stamp":
		stamp.Store(m.Text)
	case "answer":
		if c, ok := waiting.LoadAndDelete(m.ID); ok {
			c.(chan string) <- m.Text
		}
	case "net":
		ips := []net.IP{}
		for _, s := range m.Addrs {
			if ip := net.ParseIP(s).To4(); ip != nil {
				ips = append(ips, ip)
			}
		}
		broadcasts.Store(ips)
	case "show": // the app is opened again after its screen was closed
		if a := theApp; a != nil {
			go a.post(a.showMain)
		}
	case "shared":
		if a := theApp; a != nil {
			go a.post(func() { a.screenShared(m.On) })
		}
	case "leave": // from the notification
		if a := theApp; a != nil {
			go a.post(func() {
				for _, s := range slices.Clone(a.guests) {
					s.link.Close("ended")
				}
			})
		}
	case "allowed": // what the owner allowed in the phone's settings
		was, saver := touching.Swap(m.Touch), saving.Swap(m.Saver)
		if was != m.Touch || saver != m.Saver {
			if a := theApp; a != nil {
				go a.post(a.phoneChanged)
			}
		}
	case "reconnect": // the phone moved to another network
		if a := theApp; a != nil {
			go a.post(a.connectServer)
		}
	}
}

var (
	broadcasts atomic.Value // []net.IP
	stamp      atomic.Value // string: changes whenever something is copied
	waiting    sync.Map
	lastAsk    atomic.Int64
	touching   atomic.Bool // this app may touch the screen
	saving     atomic.Bool // the battery saver may stop this app
)

// ask sends a request to the Java side and waits for its answer.
func ask(op, text string) (string, error) {
	id := int(lastAsk.Add(1))
	c := make(chan string, 1)
	waiting.Store(id, c)
	emit(map[string]any{"op": op, "id": id, "text": text})
	select {
	case t := <-c:
		return t, nil
	case <-time.After(2 * time.Second):
		waiting.Delete(id)
		return "", errors.New("no answer")
	}
}

// Android lets only the app in front read what was copied, and tells the user
// each time, so it is read only when it changed and a session shares it.
func clipboardStamp() string         { s, _ := stamp.Load().(string); return s }
func clipboardReady() error          { return nil }
func clipboardRead() (string, error) { return ask("clip-read", "") }

type phoneWindow struct {
	id int
	o  windowOptions
}

func openWindow(o windowOptions) window {
	winMu.Lock()
	lastWin++
	w := &phoneWindow{lastWin, o}
	windows[w.id] = w
	winMu.Unlock()
	emit(map[string]any{"op": "open", "id": w.id, "url": o.URL, "file": o.File, "from": o.From})
	return w
}

func (w *phoneWindow) Eval(js string)            { emit(map[string]any{"op": "eval", "id": w.id, "text": js}) }
func (w *phoneWindow) EvalWithGesture(js string) { w.Eval(js) }
func (w *phoneWindow) Grow(int, int)             {}
func (w *phoneWindow) Show()                     {}
func (w *phoneWindow) Close()                    { emit(map[string]any{"op": "close", "id": w.id}) }
func (w *phoneWindow) SetFullscreen(on bool)     { emit(map[string]any{"op": "full", "on": on}) }

var awake bool // touched only from the app's loop

func stayAwake(_, screen bool) {
	if screen != awake {
		awake = screen
		emit(map[string]any{"op": "awake", "on": screen})
	}
}

func logFile() string { return filepath.Join(dataDir, "log.txt") }

// openFolder opens the phone's downloads. The program's own folder can't be
// shown on Android, so for that one the log is put into the downloads first.
func openFolder(dir string) error {
	if dir == dataDir {
		data, err := os.ReadFile(logFile())
		if err != nil {
			return err
		}
		to := theApp.filesDir()
		os.MkdirAll(to, 0o755)
		if err := os.WriteFile(filepath.Join(to, "BSM-Desk-log-"+time.Now().Format("150405")+".txt"), data, 0o644); err != nil {
			return err
		}
	}
	emit(map[string]any{"op": "folder"})
	return nil
}

func openMail(to string) error { emit(map[string]any{"op": "mail", "text": to}); return nil }

func fatal(err error)                     { log.Fatal(err) }
func shellTooltip(string)                 {}
func runShell(string, bool, bool, string) {}
func seal(b []byte) ([]byte, error)       { return b, nil } // the app's own storage is closed to other apps
func unseal(b []byte) ([]byte, error)     { return b, nil }
func systemState() map[string]any {
	return map[string]any{"phone": true, "build": phoneBuild, "touch": touching.Load(), "saver": saving.Load()}
}

// What only a computer has.
var errPhone = errors.New("not on a phone")

func elevated() bool                               { return false }
func isInstalled() bool                            { return false }
func installSelf() error                           { return errPhone }
func startInstalled() error                        { return errPhone }
func runElevated(string) error                     { return errPhone }
func printerSetup(string)                          {}
func uninstall(string)                             {}
func trayTitle(string) string                      { return "" }
func askPrinter(string) string                     { return "" }
func setAutostart(bool) error                      { return errPhone }
func lockInput(func()) bool                        { return false }
func unlockInput(bool)                             {}
func restartComputer() error                       { return errPhone }
func screens() []screen                            { return []screen{} }
func drawLine(screen, bool, float64, float64, int) {}
func clearDrawing()                                {}

// touchInput hands the events to the Java side, which touches the screen.
type touchInput struct{}

var keyNames = func() map[[2]uint16]string {
	m := map[[2]uint16]string{}
	for name, code := range keymap {
		m[code] = name
	}
	return m
}()

func touchEvent(kind string, more map[string]any) {
	if touching.Load() {
		more["op"], more["k"] = "input", kind
		emit(more)
	}
}

func newInputBackend() inputBackend  { return touchInput{} }
func (touchInput) move(x, y float64) { touchEvent("m", map[string]any{"x": x, "y": y}) }
func (touchInput) area(screen)       {}
func (touchInput) button(b int, down bool) {
	touchEvent("b", map[string]any{"b": b, "on": down})
}
func (touchInput) wheel(dx, dy int) { touchEvent("w", map[string]any{"x": dx, "y": dy}) }
func (touchInput) key(code [2]uint16, down bool) {
	touchEvent("k", map[string]any{"text": keyNames[code], "on": down})
}
func (touchInput) text(s string)  { touchEvent("t", map[string]any{"text": s}) }
func (touchInput) cursor() string { return "" }
func (touchInput) refused() bool  { return false }
func (touchInput) blocked() bool  { return false }

func setupWeb() int              { return 1 }
func lockScreen() error          { return errPhone }
func signOut() error             { return errPhone }
func startElevated(string) error { return errPhone }
