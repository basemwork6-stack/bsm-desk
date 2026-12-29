//go:build !windows && !android

package main

// Test shell: the windows live in a browser driven by test/e2e.js, which this
// program talks to over stdin and stdout.

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

func fatal(err error) { log.Fatal(err) }

var (
	outMu   sync.Mutex
	winMu   sync.Mutex
	windows = map[int]*testWindow{}
	lastWin int
	theApp  *app
)

func emit(v map[string]any) {
	outMu.Lock()
	defer outMu.Unlock()
	json.NewEncoder(os.Stdout).Encode(v)
}

type testWindow struct {
	id int
	o  windowOptions
}

func openWindow(o windowOptions) window {
	winMu.Lock()
	defer winMu.Unlock()
	lastWin++
	w := &testWindow{lastWin, o}
	windows[w.id] = w
	emit(map[string]any{"op": "open", "id": w.id, "url": o.URL, "file": o.File, "w": o.Width, "h": o.Height})
	return w
}

func (w *testWindow) Eval(js string) { emit(map[string]any{"op": "eval", "id": w.id, "js": js}) }
func (w *testWindow) EvalWithGesture(js string) {
	emit(map[string]any{"op": "eval", "id": w.id, "js": js, "gesture": true})
}
func (w *testWindow) Grow(x, y int) {
	if x > 0 {
		emit(map[string]any{"op": "size", "id": w.id, "w": x, "h": y})
	}
}
func (w *testWindow) Show()              {}
func (w *testWindow) Close()             { emit(map[string]any{"op": "close", "id": w.id}) }
func (w *testWindow) SetFullscreen(bool) {}

func shellTooltip(string) {}

func runShell(dir string, hidden, replace bool, resume string) {
	phone = os.Getenv("BSM_PHONE") != ""
	if phone {
		asPhone()
	}
	var err error
	if theApp, err = newApp(dir, os.Getenv("BSM_DOWNLOADS")); err != nil {
		fatal(err)
	}
	theApp.post(func() { theApp.resume(resume) })
	theApp.post(theApp.showMain)
	in := bufio.NewScanner(os.Stdin)
	in.Buffer(nil, 4<<20)
	for in.Scan() {
		var m struct {
			Op string
			ID int
		}
		json.Unmarshal(in.Bytes(), &m)
		winMu.Lock()
		w := windows[m.ID]
		winMu.Unlock()
		if w == nil {
			continue
		}
		if m.Op == "hide" {
			w.o.OnHide()
		}
		if m.Op == "closed" {
			w.o.OnClosed()
		}
	}
}

// asPhone plays the phone's own side: a file named .noshare says no to showing
// the screen, and one named .notouch means that touching is not turned on.
func asPhone() {
	has := func(what string) bool { _, err := os.Stat(os.Getenv("BSM_CURSOR") + what); return err == nil }
	var on atomic.Bool
	touchReady = func() bool { return !has(".notouch") }
	phoneNav = func(where string) { note("nav-" + where) }
	phoneOpen = func(what string) {
		if what == "touch" {
			os.Remove(os.Getenv("BSM_CURSOR") + ".notouch")
			theApp.post(theApp.phoneChanged)
		}
	}
	shareScreen = func(start bool) {
		if on.Swap(start) == start {
			return
		}
		if start && has(".noshare") {
			on.Store(false)
			theApp.post(func() { theApp.screenShared(false) })
			return
		}
		go func() {
			told := false
			for on.Load() {
				if theScreen.wanted() {
					if data, err := exec.Command("import", "-window", "root", "-quality", "80", "jpeg:-").Output(); err == nil && on.Load() {
						theScreen.put(data)
						if !told {
							told = true
							theApp.post(func() { theApp.screenShared(true) })
						}
					}
				}
				time.Sleep(100 * time.Millisecond)
			}
		}()
	}
}

func seal(b []byte) ([]byte, error)   { return b, nil }
func unseal(b []byte) ([]byte, error) { return b, nil }
func elevated() bool                  { return false }
func isInstalled() bool               { return false }
func installSelf() error              { return errors.New("windows only") }
func startInstalled() error           { return nil }
func runElevated(string) error        { return nil }
func printerSetup(string)             {}
func uninstall(string)                {}
func trayTitle(string) string         { return "" }
func askPrinter(string) string        { return "" }
func systemState() map[string]any     { return map[string]any{"phone": phone, "touch": touchReady()} }
func setAutostart(bool) error         { return nil }
func lockInput(func()) bool {
	return os.WriteFile(os.Getenv("BSM_CURSOR")+".lock", nil, 0o600) == nil
}
func unlockInput(bool)       { os.Remove(os.Getenv("BSM_CURSOR") + ".lock") }
func restartComputer() error { return os.WriteFile(os.Getenv("BSM_CURSOR")+".restart", nil, 0o600) }
func note(what string) error { return os.WriteFile(os.Getenv("BSM_CURSOR")+"."+what, nil, 0o600) }
func lockScreen() error      { return note("lockscreen") }
func signOut() error         { return note("signout") }

// The test answers for the person at the computer: a file named .refuse says no.
func startElevated(resume string) error {
	if _, err := os.Stat(os.Getenv("BSM_CURSOR") + ".refuse"); err == nil {
		return errors.New("refused")
	}
	return os.WriteFile(os.Getenv("BSM_CURSOR")+".resume", []byte(resume), 0o600)
}
func openMail(string) error         { return nil }
func stayAwake(system, screen bool) {}
func openFolder(string) error       { return nil }

type xInput struct {
	w, h float64
	on   screen
}

func (x *xInput) area(s screen) { x.on = s }

// The tests treat the one virtual screen as two, side by side.
func screens() []screen {
	return []screen{{N: 1, ID: -1, W: 640, H: 800, Main: true}, {N: 2, ID: -2, X: 640, W: 640, H: 800}}
}

var drawn []string

func drawLine(at screen, begin bool, x, y float64, color int) {
	drawn = append(drawn, fmt.Sprintf("%d %v %.2f %.2f %06x", at.N, begin, x, y, color))
	os.WriteFile(os.Getenv("BSM_CURSOR")+".drawn", []byte(strings.Join(drawn, "\n")), 0o600)
}
func clearDrawing() { drawn = nil; os.Remove(os.Getenv("BSM_CURSOR") + ".drawn") }

func newInputBackend() inputBackend {
	x := &xInput{}
	out, _ := exec.Command("xdotool", "getdisplaygeometry").Output()
	fmt.Sscan(string(out), &x.w, &x.h)
	return x
}

func (x *xInput) text(s string) { xdo("type", "--", s) }
func xdo(a ...string)           { exec.Command("xdotool", a...).Run() }
func (x *xInput) move(fx, fy float64) {
	w := x.w
	if x.on.N == 2 { // the first one stands for the whole screen, as most tests expect
		w = 640
	}
	xdo("mousemove", strconv.Itoa(x.on.X+int(fx*(w-1)+.5)), strconv.Itoa(int(fy*(x.h-1)+.5)))
}
func updown(down bool) string {
	if down {
		return "down"
	}
	return "up"
}
func (x *xInput) button(b int, down bool) {
	xdo("mouse"+updown(down), strconv.Itoa([]int{1, 2, 3, 8, 9}[b]))
}
func (x *xInput) wheel(dx, dy int) {
	if dy > 0 {
		xdo("click", "5")
	} else if dy < 0 {
		xdo("click", "4")
	}
}
func (x *xInput) refused() bool { return false }
func (x *xInput) blocked() bool { return false }

// The test writes the shape into a file, as there is no simple way to ask X11.
func (x *xInput) cursor() string {
	b, _ := os.ReadFile(os.Getenv("BSM_CURSOR"))
	return string(b)
}
func (x *xInput) key(c [2]uint16, down bool) { xdo("key"+updown(down), strconv.Itoa(int(c[1])+8)) }

func setupWeb() int { return 1 }
