package main

import (
	"log"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// While the input is locked, this computer's own mouse and keyboard do nothing
// and only what comes from the other side works. The hooks end with the program,
// and holding Esc for three seconds always opens the lock.

var (
	pSetHook    = user32.NewProc("SetWindowsHookExW")
	pUnhook     = user32.NewProc("UnhookWindowsHookEx")
	pNextHook   = user32.NewProc("CallNextHookEx")
	pPostThread = user32.NewProc("PostThreadMessageW")
	lockMu      sync.Mutex
	lockThread  uint32
	lockOpened  func()
	escSince    uint32
)

type mouseHook struct {
	At                point
	Data, Flags, Time uint32
}
type keyHook struct{ Vk, Scan, Flags, Time uint32 }

var onMouseHook = sync.OnceValue(func() uintptr {
	return windows.NewCallback(func(code int32, msg uintptr, e *mouseHook) uintptr {
		// Releases always pass, so that nothing held before stays down
		if code == 0 && e.Flags&1 == 0 && msg != 0x202 && msg != 0x205 && msg != 0x208 && msg != 0x20c {
			return 1
		}
		r, _, _ := pNextHook.Call(0, uintptr(code), msg, uintptr(unsafe.Pointer(e)))
		return r
	})
})

var onKeyHook = sync.OnceValue(func() uintptr {
	return windows.NewCallback(func(code int32, msg uintptr, e *keyHook) uintptr {
		if code == 0 && e.Flags&0x10 == 0 {
			down := msg == 0x100 || msg == 0x104
			if e.Vk == 0x1b {
				switch {
				case !down:
					escSince = 0
				case escSince == 0:
					escSince = max(e.Time, 1)
				case e.Time-escSince > 3000:
					escSince = 0
					go unlockInput(true)
				}
			}
			if down {
				return 1
			}
		}
		r, _, _ := pNextHook.Call(0, uintptr(code), msg, uintptr(unsafe.Pointer(e)))
		return r
	})
})

// lockInput calls opened if the person here opens the lock.
func lockInput(opened func()) bool {
	lockMu.Lock()
	defer lockMu.Unlock()
	if lockThread != 0 {
		return true
	}
	started := make(chan uint32)
	go func() {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		var m winMsg
		user32.NewProc("PeekMessageW").Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0, 0) // makes the queue
		escSince = 0
		h1, _, err := pSetHook.Call(14, onMouseHook(), instance, 0)
		h2, _, _ := pSetHook.Call(13, onKeyHook(), instance, 0)
		if h1 == 0 || h2 == 0 {
			log.Print("lock input: ", err)
			pUnhook.Call(h1)
			pUnhook.Call(h2)
			started <- 0
			return
		}
		started <- windows.GetCurrentThreadId()
		for {
			if r, _, _ := user32.NewProc("GetMessageW").Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0); int32(r) <= 0 {
				break
			}
		}
		pUnhook.Call(h1)
		pUnhook.Call(h2)
	}()
	lockThread = <-started
	lockOpened = opened
	return lockThread != 0
}

func unlockInput(byPerson bool) {
	lockMu.Lock()
	was, tell := lockThread, lockOpened
	lockThread, lockOpened = 0, nil
	if was != 0 {
		pPostThread.Call(uintptr(was), 0x12, 0, 0)
	}
	lockMu.Unlock()
	if was != 0 && byPerson && tell != nil {
		tell()
	}
}

func lockScreen() error {
	if r, _, err := user32.NewProc("LockWorkStation").Call(); r == 0 {
		return err
	}
	return nil
}

// signOut ends the person's Windows session; programs with unsaved work can still hold it up.
func signOut() error {
	if r, _, err := user32.NewProc("ExitWindowsEx").Call(0, 0x80000000); r == 0 {
		return err
	}
	return nil
}

func restartComputer() error {
	dir, err := windows.GetSystemDirectory()
	if err != nil {
		return err
	}
	c := exec.Command(filepath.Join(dir, "shutdown.exe"), "/r", "/t", "10", "/c", "طلب الجهاز المتصل إعادة تشغيل هذا الجهاز (BSM Desk)")
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	return c.Run()
}
