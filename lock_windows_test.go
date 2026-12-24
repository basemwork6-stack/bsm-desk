package main

import (
	"os"
	"os/exec"
	"testing"
	"time"
	"unsafe"
)

// Under Wine, with XDOTOOL set, holds the real Esc key. Wine reads the
// pointer's place past the hooks, so the mouse is only written down.
func TestLockInput(t *testing.T) {
	tool := os.Getenv("XDOTOOL")
	if tool == "" {
		t.Skip("needs XDOTOOL")
	}
	do := func(a ...string) {
		if err := exec.Command("cmd.exe", append([]string{"/c", "start", "/wait", "/unix", tool}, a...)...).Run(); err != nil {
			t.Log("xdotool: ", err)
		}
		time.Sleep(300 * time.Millisecond)
	}
	at := func() (p point) { pGetCursorPos.Call(uintptr(unsafe.Pointer(&p))); return }
	// a window, so that Wine hears the mouse and keyboard
	go func() {
		pMessageBox.Call(0, uintptr(unsafe.Pointer(u16("x"))), uintptr(unsafe.Pointer(u16("x"))), 0)
	}()
	time.Sleep(2 * time.Second)
	do("mousemove", "640", "400")
	do("click", "1")
	do("mousemove", "600", "380")
	do("mousemove", "610", "390")
	if p := at(); p != (point{610, 390}) {
		t.Skip("Wine does not follow the mouse here: ", p)
	}
	in := newInputBackend()
	in.move(0.75, 0.75)
	time.Sleep(200 * time.Millisecond)
	t.Log("before the lock, the other side moves it to ", at())
	do("mousemove", "610", "390")
	opened := make(chan bool, 1)
	if !lockInput(func() { opened <- true }) {
		t.Fatal("no hooks")
	}
	moves := make(chan point, 1)
	go func() { time.Sleep(100 * time.Millisecond); do("mousemove", "650", "420"); moves <- at() }()
	if p := <-moves; p == (point{650, 420}) {
		t.Log("Wine shows the X pointer itself: ", p)
	}
	w, _, _ := pGetSystemMetrics.Call(0)
	in.move(0.25, 0.25)
	time.Sleep(200 * time.Millisecond)
	if p := at(); p.X < int32(w/4)-3 || p.X > int32(w/4)+3 {
		t.Log("Wine doesn't move the X pointer for this one: ", p)
	}
	do("keydown", "Escape")
	select {
	case <-opened:
	case <-time.After(6 * time.Second):
		t.Error("Esc doesn't open the lock")
	}
	do("keyup", "Escape")
	unlockInput(false)
}
