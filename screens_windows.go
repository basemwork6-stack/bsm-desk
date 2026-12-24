package main

import (
	"math"
	"runtime"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var gdi32 = windows.NewLazySystemDLL("gdi32.dll")

type displayDevice struct {
	Size    uint32
	Name    [32]uint16
	Text    [128]uint16
	Flags   uint32
	ID, Key [128]uint16
}

// screens lists the displays as the browser does, by their device number.
func screens() (list []screen) {
	for i := 0; i < 32; i++ {
		d := displayDevice{}
		d.Size = uint32(unsafe.Sizeof(d))
		if r, _, _ := user32.NewProc("EnumDisplayDevicesW").Call(0, uintptr(i), uintptr(unsafe.Pointer(&d)), 0); r == 0 {
			break
		}
		if d.Flags&1 == 0 { // not part of the desktop
			continue
		}
		var mode [220]byte // DEVMODEW
		*(*uint16)(unsafe.Pointer(&mode[68])) = uint16(len(mode))
		if r, _, _ := user32.NewProc("EnumDisplaySettingsW").Call(uintptr(unsafe.Pointer(&d.Name)), 0xffffffff, uintptr(unsafe.Pointer(&mode))); r == 0 {
			continue
		}
		at := *(*point)(unsafe.Pointer(&mode[76]))
		w, h := *(*uint32)(unsafe.Pointer(&mode[172])), *(*uint32)(unsafe.Pointer(&mode[176]))
		list = append(list, screen{N: len(list) + 1, ID: i, X: int(at.X), Y: int(at.Y), W: int(w), H: int(h), Main: d.Flags&4 != 0})
	}
	return
}

// ---------- drawing over the screen ----------

// The pen's lines are shown in a window that covers the screen, lets every click
// through, and is transparent wherever nothing is drawn.

const (
	classPen  = "BSMDeskPen"
	penClear  = 0x00010203 // the color that is see-through
	wmPenDraw = 0x8000 + 40
	wmPenGone = 0x8000 + 41
	penStays  = 10 * time.Second
)

type stroke struct {
	color uintptr
	pts   []point
	done  int // painted so far
}

var pen struct {
	mu      sync.Mutex
	hwnd    uintptr
	at      screen
	strokes []*stroke
	last    time.Time
}

func gdi(name string, a ...uintptr) uintptr { r, _, _ := gdi32.NewProc(name).Call(a...); return r }

func (s *stroke) paint(dc uintptr, from int) {
	if len(s.pts) == 0 {
		return
	}
	pts := s.pts[from:]
	s.done = len(s.pts)
	if len(pts) == 1 { // a dot
		pts = []point{pts[0], {pts[0].X + 1, pts[0].Y}}
	}
	p := gdi("CreatePen", 0, 6, s.color)
	old := gdi("SelectObject", dc, p)
	gdi("Polyline", dc, uintptr(unsafe.Pointer(&pts[0])), uintptr(len(pts)))
	gdi("SelectObject", dc, old)
	gdi("DeleteObject", p)
}

var penProc = windows.NewCallback(func(hwnd, msg, wp, lp uintptr) uintptr {
	switch msg {
	case 0x000f: // WM_PAINT
		var ps [72]byte
		dc, _, _ := user32.NewProc("BeginPaint").Call(hwnd, uintptr(unsafe.Pointer(&ps)))
		var r rect
		user32.NewProc("GetClientRect").Call(hwnd, uintptr(unsafe.Pointer(&r)))
		b := gdi("CreateSolidBrush", penClear)
		user32.NewProc("FillRect").Call(dc, uintptr(unsafe.Pointer(&r)), b)
		gdi("DeleteObject", b)
		pen.mu.Lock()
		for _, s := range pen.strokes {
			s.paint(dc, 0)
		}
		pen.mu.Unlock()
		user32.NewProc("EndPaint").Call(hwnd, uintptr(unsafe.Pointer(&ps)))
		return 0
	case wmPenDraw: // what was added since the last time
		pen.mu.Lock()
		dc, _, _ := user32.NewProc("GetDC").Call(hwnd)
		for _, s := range pen.strokes {
			if s.done < len(s.pts) {
				s.paint(dc, max(0, s.done-1))
			}
		}
		user32.NewProc("ReleaseDC").Call(hwnd, dc)
		pen.mu.Unlock()
		return 0
	case wmTimer:
		pen.mu.Lock()
		old := time.Since(pen.last) > penStays
		pen.mu.Unlock()
		if old {
			pDestroyWindow.Call(hwnd)
		}
		return 0
	case wmPenGone:
		pDestroyWindow.Call(hwnd)
		return 0
	case wmDestroy:
		pen.mu.Lock()
		if pen.hwnd == hwnd {
			pen.hwnd, pen.strokes = 0, nil
		}
		pen.mu.Unlock()
		pPostQuitMessage.Call(0)
		return 0
	}
	r, _, _ := pDefWindowProc.Call(hwnd, msg, wp, lp)
	return r
})

var penClass = sync.OnceFunc(func() { registerClass(classPen, penProc) })

func openPen(at screen, ready chan uintptr) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	penClass()
	// layered, click-through, always on top, never active, not in the taskbar
	hwnd, _, _ := pCreateWindowEx.Call(0x80000|0x20|0x8|0x8000000|0x80, uintptr(unsafe.Pointer(u16(classPen))), 0, 0x80000000,
		uintptr(at.X), uintptr(at.Y), uintptr(at.W), uintptr(at.H), 0, 0, instance, 0)
	if hwnd != 0 {
		user32.NewProc("SetLayeredWindowAttributes").Call(hwnd, penClear, 0, 1)
		pShowWindow.Call(hwnd, 4) // without taking the focus
		user32.NewProc("UpdateWindow").Call(hwnd)
		pSetTimer.Call(hwnd, 1, 1000, 0)
	}
	ready <- hwnd
	if hwnd != 0 {
		loop()
	}
}

func drawLine(at screen, begin bool, x, y float64, color int) {
	if at.W == 0 {
		w, _, _ := pGetSystemMetrics.Call(0)
		h, _, _ := pGetSystemMetrics.Call(1)
		at.W, at.H = int(w), int(h)
	}
	pen.mu.Lock()
	defer pen.mu.Unlock()
	if pen.hwnd != 0 && pen.at != at {
		pPostMessage.Call(pen.hwnd, wmPenGone, 0, 0)
		pen.hwnd = 0
	}
	if pen.hwnd == 0 {
		pen.strokes, pen.at = nil, at
		ready := make(chan uintptr)
		go openPen(at, ready)
		pen.mu.Unlock() // its first painting needs this
		h := <-ready
		pen.mu.Lock()
		if pen.hwnd = h; h == 0 {
			return
		}
	}
	p := point{int32(math.Round(x * float64(at.W-1))), int32(math.Round(y * float64(at.H-1)))}
	n := len(pen.strokes)
	if begin || n == 0 {
		pen.strokes = append(pen.strokes, &stroke{color: uintptr(color>>16&0xff | color&0xff00 | color&0xff<<16)})
		n++
	}
	s := pen.strokes[n-1]
	if len(s.pts) > 5000 || n > 500 {
		return
	}
	s.pts = append(s.pts, p)
	pen.last = time.Now()
	pPostMessage.Call(pen.hwnd, wmPenDraw, 0, 0)
}

func clearDrawing() {
	pen.mu.Lock()
	if pen.hwnd != 0 {
		pPostMessage.Call(pen.hwnd, wmPenGone, 0, 0)
		pen.hwnd, pen.strokes = 0, nil
	}
	pen.mu.Unlock()
}
