package main

import (
	"log"
	"math"
	"sync"
	"unsafe"
)

var (
	pSendInput        = user32.NewProc("SendInput")
	pGetSystemMetrics = user32.NewProc("GetSystemMetrics")
)

// Both match the 40-byte INPUT structure of 64-bit Windows.
type mouseInput struct {
	Type              uint32
	_                 uint32
	Dx, Dy            int32
	Data, Flags, Time uint32
	Extra             uintptr
}
type keyInput struct {
	Type        uint32
	_           uint32
	Vk, Scan    uint16
	Flags, Time uint32
	Extra       uintptr
	_           [8]byte
}

type winInput struct{ target, before point }

func newInputBackend() inputBackend { return &winInput{} }

var inputFailed bool

func sendInput(in unsafe.Pointer, size uintptr) {
	n, _, err := pSendInput.Call(1, uintptr(in), size)
	if failed := n == 0; failed != inputFailed { // said once each time it changes
		inputFailed = failed
		log.Print("input refused: ", failed, " ", err)
	}
}

func sendMouse(flags uint32, dx, dy, data int32) {
	in := mouseInput{Dx: dx, Dy: dy, Data: uint32(data), Flags: flags}
	sendInput(unsafe.Pointer(&in), unsafe.Sizeof(in))
}

func (in *winInput) move(x, y float64) {
	pGetCursorPos.Call(uintptr(unsafe.Pointer(&in.before)))
	w, _, _ := pGetSystemMetrics.Call(0)
	h, _, _ := pGetSystemMetrics.Call(1)
	abs := func(v float64, size uintptr) int32 {
		px := math.Round(v * float64(size-1))
		return int32((px + 0.5) * 65536 / float64(size)) // the half pixel keeps the rounding exact
	}
	in.target = point{int32(math.Round(x * float64(w-1))), int32(math.Round(y * float64(h-1)))}
	sendMouse(0x8001, abs(x, w), abs(y, h), 0) // MOVE | ABSOLUTE on the main screen
}

func (*winInput) button(b int, down bool) {
	i := 0
	if !down {
		i = 1
	}
	data := int32(0)
	if b >= 3 {
		data = int32(b - 2)
	}
	sendMouse([][2]uint32{{0x2, 0x4}, {0x20, 0x40}, {0x8, 0x10}, {0x80, 0x100}, {0x80, 0x100}}[b][i], 0, 0, data)
}

func (*winInput) wheel(dx, dy int) {
	if dy != 0 {
		sendMouse(0x800, 0, 0, int32(-dy))
	}
	if dx != 0 {
		sendMouse(0x1000, 0, 0, int32(dx))
	}
}

func (*winInput) key(code [2]uint16, down bool) {
	in := keyInput{Type: 1, Scan: code[0] & 0xff, Flags: 0x8}
	if code[0] > 0xff {
		in.Flags |= 0x1 // the extended flag stands for the E0 prefix
	}
	if !down {
		in.Flags |= 0x2
	}
	sendInput(unsafe.Pointer(&in), unsafe.Sizeof(in))
}

type cursorInfo struct {
	Size, Flags uint32
	Cursor      uintptr
	At          point
}

var cursorShapes = sync.OnceValue(func() map[uintptr]string {
	shapes := map[uintptr]string{}
	for id, name := range map[uintptr]string{32513: "text", 32514: "wait", 32515: "crosshair", 32642: "nwse-resize", 32643: "nesw-resize", 32644: "ew-resize", 32645: "ns-resize", 32646: "move", 32648: "not-allowed", 32649: "pointer", 32650: "progress", 32651: "help"} {
		if h, _, _ := pLoadCursor.Call(0, id); h != 0 {
			shapes[h] = name
		}
	}
	return shapes
})

func (*winInput) cursor() string {
	c := cursorInfo{}
	c.Size = uint32(unsafe.Sizeof(c))
	user32.NewProc("GetCursorInfo").Call(uintptr(unsafe.Pointer(&c)))
	if s := cursorShapes()[c.Cursor]; s != "" {
		return s
	}
	return "default" // the arrow, and the shapes programs draw themselves
}

func (*winInput) refused() bool { return inputFailed }

func (in *winInput) blocked() bool {
	var now point
	pGetCursorPos.Call(uintptr(unsafe.Pointer(&now)))
	far := max(in.target.X-now.X, now.X-in.target.X, in.target.Y-now.Y, now.Y-in.target.Y) > 8
	return far && now == in.before
}
