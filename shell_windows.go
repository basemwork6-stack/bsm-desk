package main

import (
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	"github.com/wailsapp/go-webview2/pkg/edge"
	"github.com/wailsapp/go-webview2/webviewloader"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

var (
	user32   = windows.NewLazySystemDLL("user32.dll")
	shell32  = windows.NewLazySystemDLL("shell32.dll")
	kernel32 = windows.NewLazySystemDLL("kernel32.dll")
	dwmapi   = windows.NewLazySystemDLL("dwmapi.dll")

	pRegisterClassEx     = user32.NewProc("RegisterClassExW")
	pCreateWindowEx      = user32.NewProc("CreateWindowExW")
	pDefWindowProc       = user32.NewProc("DefWindowProcW")
	pDestroyWindow       = user32.NewProc("DestroyWindow")
	pShowWindow          = user32.NewProc("ShowWindow")
	pSetForegroundWindow = user32.NewProc("SetForegroundWindow")
	pIsIconic            = user32.NewProc("IsIconic")
	pGetMessage          = user32.NewProc("GetMessageW")
	pTranslateMessage    = user32.NewProc("TranslateMessage")
	pDispatchMessage     = user32.NewProc("DispatchMessageW")
	pPostMessage         = user32.NewProc("PostMessageW")
	pSetTimer            = user32.NewProc("SetTimer")
	pPostQuitMessage     = user32.NewProc("PostQuitMessage")
	pSetWindowPos        = user32.NewProc("SetWindowPos")
	pGetWindowRect       = user32.NewProc("GetWindowRect")
	pGetDpiForWindow     = user32.NewProc("GetDpiForWindow")
	pGetDpiForSystem     = user32.NewProc("GetDpiForSystem")
	pSystemParameters    = user32.NewProc("SystemParametersInfoW")
	pMonitorFromWindow   = user32.NewProc("MonitorFromWindow")
	pGetMonitorInfo      = user32.NewProc("GetMonitorInfoW")
	pGetWindowLongPtr    = user32.NewProc("GetWindowLongPtrW")
	pSetWindowLongPtr    = user32.NewProc("SetWindowLongPtrW")
	pLoadIcon            = user32.NewProc("LoadIconW")
	pLoadCursor          = user32.NewProc("LoadCursorW")
	pFlashWindow         = user32.NewProc("FlashWindow")
	pFindWindow          = user32.NewProc("FindWindowW")
	pCreatePopupMenu     = user32.NewProc("CreatePopupMenu")
	pAppendMenu          = user32.NewProc("AppendMenuW")
	pTrackPopupMenu      = user32.NewProc("TrackPopupMenu")
	pGetCursorPos        = user32.NewProc("GetCursorPos")
	pMessageBox          = user32.NewProc("MessageBoxW")
	pShellNotifyIcon     = shell32.NewProc("Shell_NotifyIconW")
	pGetModuleHandle     = kernel32.NewProc("GetModuleHandleW")
)

const (
	wmDestroy       = 0x0002
	wmSize          = 0x0005
	wmClose         = 0x0010
	wmActivate      = 0x0006
	wmGetMinMaxInfo = 0x0024
	wmDpiChanged    = 0x02E0
	wmMove          = 0x0003
	wmQueryEnd      = 0x0011
	wmTimer         = 0x0113
	wmRun           = 0x8001 // run queued work
	wmTray          = 0x8002
	wmShowMain      = 0x8003
	classPage       = "BSMDeskPage"
	classTray       = "BSMDeskTray"
	overlapped      = 0x00CF0000
	clipChildren    = 0x02000000
)

type rect struct{ L, T, R, B int32 }
type point struct{ X, Y int32 }
type winMsg struct {
	Hwnd    uintptr
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	Pt      point
}
type wndClassEx struct {
	Size, Style                        uint32
	WndProc                            uintptr
	ClsExtra, WndExtra                 int32
	Instance, Icon, Cursor, Background uintptr
	MenuName, ClassName                *uint16
	IconSm                             uintptr
}
type monitorInfo struct {
	Size          uint32
	Monitor, Work rect
	Flags         uint32
}
type notifyIcon struct {
	Size            uint32
	Wnd             uintptr
	ID, Flags, Msg  uint32
	Icon            uintptr
	Tip             [128]uint16
	State, StateMsk uint32
	Info            [256]uint16
	Timeout         uint32
	InfoTitle       [64]uint16
	InfoFlags       uint32
	GUID            [16]byte
	BalloonIcon     uintptr
}

func u16(s string) *uint16 { p, _ := windows.UTF16PtrFromString(s); return p }

func fatal(err error) {
	log.Print(err)
	pMessageBox.Call(0, uintptr(unsafe.Pointer(u16(err.Error()))), uintptr(unsafe.Pointer(u16("BSM Desk"))), 0x10)
	os.Exit(1)
}

// nativeWindow is a window with its own thread, message loop and web view.
type nativeWindow struct {
	hwnd    uintptr
	opts    windowOptions
	web     *edge.Chromium
	mu      sync.Mutex
	queue   []func()
	gone    bool
	ready   bool
	full    bool
	style   uintptr
	restore rect
}

var (
	windowsMu    sync.Mutex
	windowByHwnd = map[uintptr]*nativeWindow{}
	theApp       *app
	webDir       string
	appIcon      uintptr
	instance     uintptr
	trayWnd      uintptr
	tray         notifyIcon
	trayMu       sync.Mutex
)

func (w *nativeWindow) do(f func()) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.gone {
		return
	}
	w.queue = append(w.queue, f)
	if w.hwnd != 0 {
		pPostMessage.Call(w.hwnd, wmRun, 0, 0)
	}
}

func (w *nativeWindow) runQueue() {
	if !w.ready {
		return // the web view is still starting
	}
	for {
		w.mu.Lock()
		if len(w.queue) == 0 || w.gone {
			w.mu.Unlock()
			return
		}
		f := w.queue[0]
		w.queue = w.queue[1:]
		w.mu.Unlock()
		f()
	}
}

func (w *nativeWindow) Eval(js string) { w.do(func() { w.web.Eval(js) }) }

// EvalWithGesture runs a script as if a click had started it, which screen
// capture requires.
func (w *nativeWindow) EvalWithGesture(js string) {
	w.do(func() {
		if err := w.web.EvalWithGesture(js); err != nil {
			log.Print("evaluate: ", err)
			w.web.Eval(js)
		}
	})
}

func (w *nativeWindow) Show() {
	w.do(func() {
		cmd := uintptr(5)
		if r, _, _ := pIsIconic.Call(w.hwnd); r != 0 {
			cmd = 9
		}
		pShowWindow.Call(w.hwnd, cmd)
		pSetForegroundWindow.Call(w.hwnd)
	})
}

func (w *nativeWindow) Close() { w.do(w.destroy) }

// destroy ends the web view first; the other order leaves it without a window.
func (w *nativeWindow) destroy() {
	if w.ready {
		w.ready = false
		w.web.Close()
	}
	pDestroyWindow.Call(w.hwnd)
}

func (w *nativeWindow) SetFullscreen(on bool) {
	w.do(func() {
		if on == w.full {
			return
		}
		w.full = on
		const gwlStyle = ^uintptr(15)
		if on {
			w.style, _, _ = pGetWindowLongPtr.Call(w.hwnd, gwlStyle)
			pGetWindowRect.Call(w.hwnd, uintptr(unsafe.Pointer(&w.restore)))
			m, _, _ := pMonitorFromWindow.Call(w.hwnd, 2)
			mi := monitorInfo{Size: uint32(unsafe.Sizeof(monitorInfo{}))}
			pGetMonitorInfo.Call(m, uintptr(unsafe.Pointer(&mi)))
			pSetWindowLongPtr.Call(w.hwnd, gwlStyle, w.style&^uintptr(overlapped))
			r := mi.Monitor
			pSetWindowPos.Call(w.hwnd, 0, uintptr(r.L), uintptr(r.T), uintptr(r.R-r.L), uintptr(r.B-r.T), 0x0020)
		} else {
			pSetWindowLongPtr.Call(w.hwnd, gwlStyle, w.style)
			r := w.restore
			pSetWindowPos.Call(w.hwnd, 0, uintptr(r.L), uintptr(r.T), uintptr(r.R-r.L), uintptr(r.B-r.T), 0x0020)
		}
	})
}

func (w *nativeWindow) Grow(width, height int) {
	w.do(func() {
		zoomed, _, _ := user32.NewProc("IsZoomed").Call(w.hwnd)
		small, _, _ := pIsIconic.Call(w.hwnd)
		if width == 0 || w.full || zoomed != 0 || small != 0 {
			return
		}
		m, _, _ := pMonitorFromWindow.Call(w.hwnd, 2)
		mi := monitorInfo{Size: uint32(unsafe.Sizeof(monitorInfo{}))}
		pGetMonitorInfo.Call(m, uintptr(unsafe.Pointer(&mi)))
		var r rect
		pGetWindowRect.Call(w.hwnd, uintptr(unsafe.Pointer(&r)))
		scale := scaleOf(w.hwnd)
		wide := min(max(r.R-r.L, int32(float64(width)*scale)), mi.Work.R-mi.Work.L)
		high := min(max(r.B-r.T, int32(float64(height)*scale)), mi.Work.B-mi.Work.T)
		if wide <= r.R-r.L && high <= r.B-r.T {
			return
		}
		// Around the same middle, but all of it on the screen
		x := max(mi.Work.L, min(r.L-(wide-(r.R-r.L))/2, mi.Work.R-wide))
		y := max(mi.Work.T, min(r.T-(high-(r.B-r.T))/2, mi.Work.B-high))
		pSetWindowPos.Call(w.hwnd, 0, uintptr(x), uintptr(y), uintptr(wide), uintptr(high), 0x0014)
	})
}

func scaleOf(hwnd uintptr) float64 {
	if pGetDpiForWindow.Find() != nil {
		return 1
	}
	if d, _, _ := pGetDpiForWindow.Call(hwnd); d != 0 {
		return float64(d) / 96
	}
	return 1
}

var pageProc = windows.NewCallback(func(hwnd, msg, wp, lp uintptr) uintptr {
	windowsMu.Lock()
	w := windowByHwnd[hwnd]
	windowsMu.Unlock()
	if w != nil {
		switch msg {
		case wmRun:
			w.runQueue()
			return 0
		case wmSize:
			if w.ready && wp != 1 {
				w.web.Resize()
			}
			return 0
		case wmMove:
			if w.ready {
				w.web.NotifyParentWindowPositionChanged()
			}
		case wmActivate:
			if w.ready && wp&0xffff != 0 && wp>>16 == 0 { // active and not minimized
				w.web.Focus()
			}
		case wmClose:
			if w.opts.KeepOnClose && !theApp.quitting {
				pShowWindow.Call(hwnd, 0)
				trayHint()
				if w.opts.OnHide != nil {
					w.opts.OnHide()
				}
				return 0
			}
			w.destroy()
			return 0
		case wmDpiChanged:
			r := (*rect)(*(*unsafe.Pointer)(unsafe.Pointer(&lp)))
			pSetWindowPos.Call(hwnd, 0, uintptr(r.L), uintptr(r.T), uintptr(r.R-r.L), uintptr(r.B-r.T), 0x0014)
			if w.ready {
				w.fitZoom()
			}
			return 0
		case wmDestroy:
			w.mu.Lock()
			w.gone = true
			w.mu.Unlock()
			windowsMu.Lock()
			delete(windowByHwnd, hwnd)
			windowsMu.Unlock()
			pPostQuitMessage.Call(0)
			return 0
		}
	}
	r, _, _ := pDefWindowProc.Call(hwnd, msg, wp, lp)
	return r
})

// fitZoom asks the page for its pixel ratio and corrects it to the screen's.
func (w *nativeWindow) fitZoom() { w.web.Eval("window.__ratio&&window.__ratio()") }

func (w *nativeWindow) onRatio(ratio float64) {
	c := w.web.GetController()
	zoom, err := c.GetZoomFactor()
	if err != nil || ratio <= 0 {
		return
	}
	if want := zoom * scaleOf(w.hwnd) / ratio; want/zoom > 1.02 || want/zoom < 0.98 {
		c.PutZoomFactor(want)
	}
}

var browserArgs = []string{
	// Shares the whole screen after this program's own approval step, without the
	// browser asking again. It matches "Entire screen" and "Screen 1", hence the
	// language. If nothing matches, the browser shows its own chooser.
	"--auto-select-desktop-capture-source=creen", "--lang=en-US",
	"--autoplay-policy=no-user-gesture-required",
	"--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
	"--disable-features=WebRtcHideLocalIpsWithMdns,CalculateNativeWinOcclusion,Translate,msSmartScreenProtection",
}

// webFolder is the browser's own folder. Copies that run as administrator use
// another one, as Windows doesn't let the two kinds share a running browser.
func webFolder(dir string, admin bool, try int) string {
	name := "web"
	if admin {
		name += "-admin"
	}
	if try > 0 {
		name += "-" + strconv.Itoa(try+1)
	}
	return filepath.Join(dir, name)
}

// webWaits are the pauses before each new attempt. An older copy that was just
// replaced, as when installing, leaves its browser closing for a moment, and a
// browser that is closing refuses to open anything new in the same folder.
var webWaits = []time.Duration{0, 500 * time.Millisecond, time.Second, 2 * time.Second, 3 * time.Second}

// startWeb puts a web view into the window, trying again when it is refused,
// and in the end with a new folder in case something keeps hold of the old one.
func (w *nativeWindow) startWeb(hwnd uintptr) (*edge.Chromium, bool) {
	o := w.opts
	var last error
	for folder := webTry.Load(); folder < 3; folder++ {
		for _, wait := range webWaits {
			if !w.pause(wait) {
				return w.web, false
			}
			c := edge.NewChromium()
			w.web = c
			c.DataPath = webFolder(webDir, elevated(), int(folder))
			c.AdditionalBrowserArgs = browserArgs
			if o.Source != "" {
				c.DataPath += "-" + strings.ReplaceAll(o.Source, " ", "-")
				c.AdditionalBrowserArgs = append([]string{"--auto-select-desktop-capture-source=" + o.Source}, browserArgs[1:]...)
			}
			c.SetErrorCallback(func(err error) { last = err; log.Print("webview: ", err) })
			c.SetPermission(edge.CoreWebView2PermissionKindMicrophone, edge.CoreWebView2PermissionStateAllow)
			c.SetPermission(edge.CoreWebView2PermissionKindCamera, edge.CoreWebView2PermissionStateAllow)
			c.MessageCallback = func(s string, _ *edge.ICoreWebView2, _ *edge.ICoreWebView2WebMessageReceivedEventArgs) {
				var ratio float64
				if n, _ := fmt.Sscanf(s, "ratio %g", &ratio); n == 1 {
					w.onRatio(ratio)
				}
			}
			c.ProcessFailedCallback = func(_ *edge.ICoreWebView2, args *edge.ICoreWebView2ProcessFailedEventArgs) {
				kind, _ := args.GetProcessFailedKind()
				log.Printf("web process failed: kind %d in %s", kind, o.File)
				// 0 is the whole browser and 1 this page; the others recover by themselves
				if kind <= 1 {
					w.do(w.destroy)
				}
			}
			if embedWeb(c, hwnd) {
				webTry.Store(folder) // the next windows start with what works
				return c, true
			}
			if !alive(hwnd) {
				return c, false
			}
			log.Printf("web view did not start: %s, folder %s", o.File, filepath.Base(c.DataPath))
		}
	}
	if o.File == "main.html" {
		fatal(fmt.Errorf("تعذّر تشغيل WebView2، وهو مكوّن من مايكروسوفت يعرض نوافذ البرنامج.\n\nأعد تشغيل الجهاز، ثم افتح البرنامج من جديد. إن تكرر ذلك، فأعد تثبيت WebView2 من موقع مايكروسوفت.\n\n(%s: %v)", version, last))
	}
	return w.web, false
}

var (
	webTry   atomic.Int32
	embedWeb = (*edge.Chromium).Embed // replaced in tests
)

// pause waits while the window goes on answering Windows.
func (w *nativeWindow) pause(d time.Duration) bool {
	for end := time.Now().Add(d); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		var m winMsg
		for {
			if r, _, _ := user32.NewProc("PeekMessageW").Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0, 1); r == 0 {
				break
			}
			if m.Message == 0x12 { // WM_QUIT, which the caller's loop has to see
				pPostQuitMessage.Call(0)
				return false
			}
			pTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
			pDispatchMessage.Call(uintptr(unsafe.Pointer(&m)))
		}
	}
	return alive(w.hwnd)
}

func openWindow(o windowOptions) window {
	w := &nativeWindow{opts: o}
	go w.run()
	return w
}

func (w *nativeWindow) run() {
	runtime.LockOSThread() // never unlocked: the thread ends with the window
	windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED)
	o := w.opts
	scale := 1.0
	if pGetDpiForSystem.Find() == nil {
		d, _, _ := pGetDpiForSystem.Call()
		scale = float64(d) / 96
	}
	var work rect
	pSystemParameters.Call(0x30, 0, uintptr(unsafe.Pointer(&work)), 0)
	width, height := int32(float64(o.Width)*scale), int32(float64(o.Height)*scale)
	width, height = min(width, work.R-work.L), min(height, work.B-work.T)
	x, y := work.L+(work.R-work.L-width)/2, work.T+(work.B-work.T-height)/2
	if o.Corner {
		x, y = work.R-width-12, work.B-height-12
	}
	style, ex := uintptr(overlapped|clipChildren), uintptr(0)
	if o.Fixed {
		style &^= 0x00040000 | 0x00010000 | 0x00020000
	}
	if o.OnTop {
		ex |= 0x8
	}
	if o.OffScreen { // no taskbar button and never active
		x, y = -30000, -30000
		ex |= 0x80 | 0x8000000
	}
	hwnd, _, err := pCreateWindowEx.Call(ex, uintptr(unsafe.Pointer(u16(classPage))), uintptr(unsafe.Pointer(u16(o.Title))), style, uintptr(x), uintptr(y), uintptr(width), uintptr(height), 0, 0, instance, 0)
	if hwnd == 0 {
		fatal(fmt.Errorf("window: %w", err))
	}
	windowsMu.Lock()
	windowByHwnd[hwnd] = w
	windowsMu.Unlock()
	w.mu.Lock()
	w.hwnd = hwnd
	w.mu.Unlock()
	if o.OffScreen {
		pShowWindow.Call(hwnd, 4)
	} else if !o.Hidden {
		pShowWindow.Call(hwnd, 5)
		pSetForegroundWindow.Call(hwnd)
		if o.OnTop {
			pFlashWindow.Call(hwnd, 1)
		}
	}

	c, started := w.startWeb(hwnd)
	if alive(hwnd) && !started {
		pDestroyWindow.Call(hwnd)
	}
	if alive(hwnd) {
		if s, err := c.GetSettings(); err == nil {
			dev := os.Getenv("BSMDESK_DEBUG") != ""
			s.PutAreDevToolsEnabled(dev)
			s.PutAreDefaultContextMenusEnabled(dev)
			s.PutIsStatusBarEnabled(false)
			s.PutIsZoomControlEnabled(false)
			s.PutAreBrowserAcceleratorKeysEnabled(dev)
			s.PutIsPinchZoomEnabled(false)
		}
		c.PutIsPasswordAutosaveEnabled(false)
		c.PutIsGeneralAutofillEnabled(false)
		c.Resize()
		c.Show()
		c.Navigate(o.URL)
		if !o.OffScreen {
			c.Focus()
		}
		w.ready = true
		w.runQueue()
		loop()
		if w.ready { // closed from outside
			w.ready = false
			c.Close()
		}
	}
	o.OnClosed()
	// The browser may still have calls for this thread, so it stays a little longer
	pSetTimer.Call(0, 0, 5000, 0)
	var m winMsg
	for {
		if r, _, _ := pGetMessage.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0); int32(r) < 0 || (m.Hwnd == 0 && m.Message == wmTimer) {
			break
		}
		pDispatchMessage.Call(uintptr(unsafe.Pointer(&m)))
	}
}

func alive(hwnd uintptr) bool {
	windowsMu.Lock()
	defer windowsMu.Unlock()
	return windowByHwnd[hwnd] != nil
}

func loop() {
	var m winMsg
	for {
		r, _, _ := pGetMessage.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(r) <= 0 {
			return
		}
		pTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		pDispatchMessage.Call(uintptr(unsafe.Pointer(&m)))
	}
}

// ---------- tray icon ----------

func setText(dst []uint16, s string) {
	u, _ := windows.UTF16FromString(s)
	if len(u) > len(dst) {
		u = append(u[:len(dst)-1], 0)
	}
	clear(dst)
	copy(dst, u)
}

var tips = sync.OnceValue(func() chan string {
	c := make(chan string, 64)
	go func() { // Windows' own shell can be slow to answer
		for s := range c {
			setTooltip(s)
		}
	}()
	return c
})

func shellTooltip(s string) {
	select {
	case tips() <- s:
	default:
	}
}

func setTooltip(s string) {
	trayMu.Lock()
	defer trayMu.Unlock()
	if tray.Wnd != 0 {
		setText(tray.Tip[:], s)
		tray.Flags = 7
		pShellNotifyIcon.Call(1, uintptr(unsafe.Pointer(&tray)))
	}
}

func trayHint() {
	theApp.post(func() {
		if theApp.set.TrayHintShown {
			return
		}
		theApp.set.TrayHintShown = true
		theApp.set.save()
		trayMu.Lock()
		defer trayMu.Unlock()
		n := tray
		n.Flags = 0x10
		setText(n.InfoTitle[:], "BSM Desk ما زال يعمل")
		setText(n.Info[:], "ستجده بجانب الساعة. لإيقافه: زر الفأرة الأيمن ثم «إنهاء».")
		pShellNotifyIcon.Call(1, uintptr(unsafe.Pointer(&n)))
	})
}

var trayProc = windows.NewCallback(func(hwnd, msg, wp, lp uintptr) uintptr {
	switch msg {
	case wmShowMain:
		theApp.post(theApp.showMain)
		return 0
	case wmTray:
		switch lp & 0xffff {
		case 0x0202:
			theApp.post(theApp.showMain)
		case 0x0205:
			menu, _, _ := pCreatePopupMenu.Call()
			pAppendMenu.Call(menu, 0, 1, uintptr(unsafe.Pointer(u16("فتح BSM Desk"))))
			pAppendMenu.Call(menu, 0, 2, uintptr(unsafe.Pointer(u16("إنهاء"))))
			var p point
			pGetCursorPos.Call(uintptr(unsafe.Pointer(&p)))
			pSetForegroundWindow.Call(hwnd)
			switch cmd, _, _ := pTrackPopupMenu.Call(menu, 0x0100, uintptr(p.X), uintptr(p.Y), 0, hwnd, 0); cmd {
			case 1:
				theApp.post(theApp.showMain)
			case 2:
				pDestroyWindow.Call(hwnd)
			}
		}
		return 0
	case wmDestroy:
		pPostQuitMessage.Call(0)
		return 0
	}
	r, _, _ := pDefWindowProc.Call(hwnd, msg, wp, lp)
	return r
})

func registerClass(name string, proc uintptr) {
	cursor, _, _ := pLoadCursor.Call(0, 32512)
	wc := wndClassEx{WndProc: proc, Instance: instance, Icon: appIcon, IconSm: appIcon, Cursor: cursor, Background: 6, ClassName: u16(name)}
	wc.Size = uint32(unsafe.Sizeof(wc))
	if r, _, err := pRegisterClassEx.Call(uintptr(unsafe.Pointer(&wc))); r == 0 {
		fatal(fmt.Errorf("window class: %w", err))
	}
}

func needWebView() {
	v, err := webviewloader.GetAvailableCoreWebView2BrowserVersionString("")
	if err == nil && v != "" {
		log.Print("webview2 ", v)
		return
	}
	text := "يحتاج البرنامج إلى مكوّن مجاني من مايكروسوفت اسمه WebView2، وهو غير موجود على هذا الجهاز.\n\nهل تريد فتح صفحة تنزيله؟ بعد تثبيته افتح البرنامج من جديد."
	if r, _, _ := pMessageBox.Call(0, uintptr(unsafe.Pointer(u16(text))), uintptr(unsafe.Pointer(u16("BSM Desk"))), 0x34); r == 6 {
		windows.ShellExecute(0, u16("open"), u16("https://go.microsoft.com/fwlink/p/?LinkId=2124703"), nil, nil, 1)
	}
	os.Exit(1)
}

func trayTitle(dir string) string { return "BSMDesk " + dir }

func runShell(dir string, hidden, replace bool) {
	runtime.LockOSThread()
	os.MkdirAll(dir, 0o700)
	instance, _, _ = pGetModuleHandle.Call(0)
	// A second start shows the running copy, unless that one is older
	mutexName := "BSMDesk-" + b64.EncodeToString([]byte(dir))
	if len(mutexName) > 200 {
		mutexName = mutexName[:200]
	}
	for try := 0; ; try++ {
		h, err := windows.CreateMutex(nil, false, u16(mutexName))
		if !errors.Is(err, windows.ERROR_ALREADY_EXISTS) || try == 3 {
			break // held until the program ends
		}
		windows.CloseHandle(h)
		if !replaceRunning(trayTitle(dir), replace) {
			return
		}
		replace = false // two copies started together don't keep replacing each other
	}
	openLog(dir)
	needWebView()
	appIcon, _, _ = pLoadIcon.Call(instance, 1)
	webDir = dir
	registerClass(classPage, pageProc)
	registerClass(classTray, trayProc)
	downloads, err := windows.KnownFolderPath(windows.FOLDERID_Downloads, 0)
	if err != nil {
		downloads = dir
	}
	if theApp, err = newApp(dir, downloads); err != nil {
		fatal(err)
	}
	trayWnd, _, _ = pCreateWindowEx.Call(0, uintptr(unsafe.Pointer(u16(classTray))), uintptr(unsafe.Pointer(u16(trayTitle(dir)))), 0, 0, 0, 0, 0, 0, 0, instance, 0)
	for _, m := range []uintptr{wmShowMain, wmClose} { // when running as administrator, still hear from an ordinary copy
		user32.NewProc("ChangeWindowMessageFilterEx").Call(trayWnd, m, 1, 0)
	}
	trayMu.Lock()
	tray = notifyIcon{Wnd: trayWnd, ID: 1, Flags: 7, Msg: wmTray, Icon: appIcon}
	tray.Size = uint32(unsafe.Sizeof(tray))
	setText(tray.Tip[:], "BSM Desk")
	pShellNotifyIcon.Call(0, uintptr(unsafe.Pointer(&tray)))
	trayMu.Unlock()
	if !hidden {
		theApp.post(theApp.showMain)
	}
	loop()
	done := make(chan struct{})
	go theApp.post(func() { theApp.quit(); close(done) })
	select {
	case <-done:
	case <-time.After(3 * time.Second): // stuck, but it still has to end
	}
	pShellNotifyIcon.Call(2, uintptr(unsafe.Pointer(&tray)))
}

// ---------- system services ----------

func seal(b []byte) ([]byte, error)   { return dpapi(b, true) }
func unseal(b []byte) ([]byte, error) { return dpapi(b, false) }

func dpapi(b []byte, protect bool) ([]byte, error) {
	in := windows.DataBlob{Size: uint32(len(b)), Data: &b[0]}
	var out windows.DataBlob
	var err error
	if protect {
		err = windows.CryptProtectData(&in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out)
	} else {
		err = windows.CryptUnprotectData(&in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out)
	}
	if err != nil {
		return nil, err
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
	return append([]byte{}, unsafe.Slice(out.Data, out.Size)...), nil
}

func setAutostart(on bool) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	return autostartFor(exe, on)
}

func autostartFor(exe string, on bool) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, `Software\Microsoft\Windows\CurrentVersion\Run`, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	if !on {
		if err = k.DeleteValue("BSMDesk"); errors.Is(err, registry.ErrNotExist) {
			err = nil
		}
		return err
	}
	return k.SetStringValue("BSMDesk", `"`+exe+`" -hidden`)
}

func systemState() map[string]any {
	return map[string]any{"windows": true, "installed": isInstalled(), "admin": elevated(), "printer": hasPrinter()}
}

func askPrinter(file string) error { return runElevated(`-add-printer "` + file + `"`) }

func openMail(to string) error {
	return windows.ShellExecute(0, u16("open"), u16("mailto:"+to), nil, nil, 1)
}

// The state belongs to the thread that asks for it, so one thread does it all.
var awake = sync.OnceValue(func() chan uintptr {
	c := make(chan uintptr, 16)
	go func() {
		runtime.LockOSThread()
		last := uintptr(0)
		for flags := range c {
			if flags != last {
				last = flags
				r, _, _ := kernel32.NewProc("SetThreadExecutionState").Call(flags)
				log.Printf("stay awake %#x: %v", flags, r != 0)
			}
		}
	}()
	return c
})

func stayAwake(system, screen bool) {
	flags := uintptr(0x80000000) // ES_CONTINUOUS
	if system {
		flags |= 1
	}
	if screen {
		flags |= 2
	}
	select {
	case awake() <- flags:
	default:
	}
}

func openFolder(dir string) error { return exec.Command("explorer.exe", dir).Start() }

// openLog keeps this run's log and the one before it, crashes included.
func openLog(dir string) {
	name := filepath.Join(dir, "log.txt")
	os.Rename(name, filepath.Join(dir, "log-before.txt"))
	if f, err := os.Create(name); err == nil {
		log.SetOutput(f)
		debug.SetCrashOutput(f, debug.CrashOptions{})
	}
	exe, _ := os.Executable()
	log.Print("BSM Desk ", version, " ", exe, " administrator: ", elevated())
}
