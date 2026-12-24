package main

import (
	"errors"
	"runtime"
	"strconv"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// clipboardStamp changes whenever something is copied. It never waits.
func clipboardStamp() string {
	n, _, _ := user32.NewProc("GetClipboardSequenceNumber").Call()
	return strconv.FormatUint(uint64(n), 10)
}

// clipboardReady tells whether the program that owns the clipboard answers.
// Text is often handed over only when it is read, and a program that is stuck
// would keep the reader waiting with it.
func clipboardReady() error {
	owner, _, _ := user32.NewProc("GetClipboardOwner").Call()
	if owner == 0 {
		return nil
	}
	var answer uintptr
	// WM_NULL, giving up at once when the program is known to hang
	if r, _, _ := user32.NewProc("SendMessageTimeoutW").Call(owner, 0, 0, 0, 0x2, 400, uintptr(unsafe.Pointer(&answer))); r == 0 {
		return errors.New("the program that copied does not answer")
	}
	return nil
}

func clipboardRead() (string, error) {
	const text = 13 // CF_UNICODETEXT
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if r, _, _ := user32.NewProc("IsClipboardFormatAvailable").Call(text); r == 0 {
		return "", nil
	}
	if err := clipboardReady(); err != nil {
		return "", err
	}
	for try := 0; ; try++ {
		if r, _, err := user32.NewProc("OpenClipboard").Call(0); r != 0 {
			break
		} else if try == 20 {
			return "", err
		}
		time.Sleep(10 * time.Millisecond)
	}
	defer user32.NewProc("CloseClipboard").Call()
	h, _, err := user32.NewProc("GetClipboardData").Call(text)
	if h == 0 {
		return "", err
	}
	size, _, _ := kernel32.NewProc("GlobalSize").Call(h)
	p, _, err := kernel32.NewProc("GlobalLock").Call(h)
	if p == 0 {
		return "", err
	}
	defer kernel32.NewProc("GlobalUnlock").Call(h)
	return windows.UTF16ToString(unsafe.Slice((*uint16)(*(*unsafe.Pointer)(unsafe.Pointer(&p))), size/2)), nil
}
