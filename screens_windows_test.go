package main

import (
	"os"
	"testing"
	"time"
)

func TestScreensAndPen(t *testing.T) {
	list := screens()
	w, _, _ := pGetSystemMetrics.Call(0)
	if len(list) == 0 || list[0].N != 1 || !list[0].Main || list[0].W != int(w) {
		t.Fatal(list, w)
	}
	t.Log(list)
	(&winInput{}).area(list[0])
	for i := range 40 {
		drawLine(list[0], i == 0, 0.2+float64(i)/100, 0.3+float64(i%8)/40, 0x22c55e)
	}
	pen.mu.Lock()
	shown := pen.hwnd != 0
	pen.mu.Unlock()
	if !shown {
		t.Fatal("no window to draw in")
	}
	if os.Getenv("LOOK") != "" { // time to take a picture
		time.Sleep(4 * time.Second)
	}
	clearDrawing()
	drawLine(list[0], true, 0.5, 0.5, 0xff0000)
	time.Sleep(14 * time.Second)
	pen.mu.Lock()
	defer pen.mu.Unlock()
	if pen.hwnd != 0 {
		t.Error("the drawing stays")
	}
}
