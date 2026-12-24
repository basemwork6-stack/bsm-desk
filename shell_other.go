//go:build !windows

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
	"sync"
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

func runShell(dir string, hidden, replace bool) {
	var err error
	if theApp, err = newApp(dir, os.Getenv("BSM_DOWNLOADS")); err != nil {
		fatal(err)
	}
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
func askPrinter(string) error         { return nil }
func systemState() map[string]any     { return map[string]any{} }
func setAutostart(bool) error         { return nil }
func lockInput(func()) bool {
	return os.WriteFile(os.Getenv("BSM_CURSOR")+".lock", nil, 0o600) == nil
}
func unlockInput(bool)              { os.Remove(os.Getenv("BSM_CURSOR") + ".lock") }
func restartComputer() error        { return os.WriteFile(os.Getenv("BSM_CURSOR")+".restart", nil, 0o600) }
func openMail(string) error         { return nil }
func stayAwake(system, screen bool) {}
func openFolder(string) error       { return nil }

type xInput struct{ w, h float64 }

func newInputBackend() inputBackend {
	x := &xInput{}
	out, _ := exec.Command("xdotool", "getdisplaygeometry").Output()
	fmt.Sscan(string(out), &x.w, &x.h)
	return x
}

func xdo(a ...string) { exec.Command("xdotool", a...).Run() }
func (x *xInput) move(fx, fy float64) {
	xdo("mousemove", strconv.Itoa(int(fx*(x.w-1)+.5)), strconv.Itoa(int(fy*(x.h-1)+.5)))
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
