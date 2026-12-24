package main

import (
	"path/filepath"
	"runtime"
	"testing"
	"time"
	"unsafe"

	"github.com/wailsapp/go-webview2/pkg/edge"
)

// A browser that refuses at first, as while the replaced copy's one is closing.
func TestWebRetries(t *testing.T) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	instance, _, _ = pGetModuleHandle.Call(0)
	registerClass(classPage, pageProc)
	webDir = t.TempDir()
	defer func() { embedWeb = (*edge.Chromium).Embed; webTry.Store(0) }()
	for _, c := range []struct {
		refuse int
		folder string
	}{{0, "web"}, {3, "web"}, {5, "web-2"}} {
		webTry.Store(0)
		hwnd, _, _ := pCreateWindowEx.Call(0, uintptr(unsafe.Pointer(u16(classPage))), 0, 0, 0, 0, 10, 10, 0, 0, instance, 0)
		w := &nativeWindow{hwnd: hwnd, opts: windowOptions{File: "main.html"}}
		windowsMu.Lock()
		windowByHwnd[hwnd] = w
		windowsMu.Unlock()
		n, used := 0, ""
		embedWeb = func(e *edge.Chromium, _ uintptr) bool {
			n++
			used = filepath.Base(e.DataPath)
			return n > c.refuse
		}
		start := time.Now()
		if _, ok := w.startWeb(hwnd); !ok || n != c.refuse+1 {
			t.Error(ok, n)
		}
		if want := filepath.Base(webFolder(webDir, elevated(), int(webTry.Load()))); used != want || (webTry.Load() == 1) != (c.folder == "web-2") {
			t.Error(used, want, c.folder)
		}
		t.Log(c.refuse, " refusals: ", used, time.Since(start).Round(100*time.Millisecond))
	}
}
