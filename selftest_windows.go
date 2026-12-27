//go:build selftest

package main

// A diagnostic build: two copies of the program on this computer connect to each
// other, one controls the other, and both write what happened to BSM-Desk-test.

import (
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func init() { selfTest = runSelfTest }

func cursorAt() point {
	var p point
	pGetCursorPos.Call(uintptr(unsafe.Pointer(&p)))
	return p
}

// spy logs what reaches Windows and what Windows answers.
type spy struct {
	inputBackend
	n int
}

func (s *spy) note(f string, a ...any) {
	if s.n++; s.n <= 60 {
		log.Printf("input: "+f+" -> cursor %v", append(a, cursorAt())...)
	}
}
func (s *spy) move(x, y float64) {
	s.inputBackend.move(x, y)
	s.note("move %.3f %.3f blocked %v", x, y, s.blocked())
}
func (s *spy) button(b int, d bool)    { s.inputBackend.button(b, d); s.note("button %d %v", b, d) }
func (s *spy) wheel(x, y int)          { s.note("wheel %d %d (not turned in this test)", x, y) }
func (s *spy) key(c [2]uint16, d bool) { s.inputBackend.key(c, d); s.note("key %v %v", c, d) }

// Places on the controlled side, as fractions of its screen, for the other copy.
const places = `(() => { const at = (id) => { const r = document.getElementById(id).getBoundingClientRect(); return [(r.x + r.width / 2) * devicePixelRatio, (r.y + r.height / 2) * devicePixelRatio]; };
 desk.call('test:rect', at('text'), at('control')); })()`
const click = `((fx, fy) => { const r = document.getElementById('screen').getBoundingClientRect(), k = Math.min(r.width / video.videoWidth, r.height / video.videoHeight);
 desk.call('test:click', r.left + r.width / 2 + (fx - 0.5) * video.videoWidth * k, r.top + r.height / 2 + (fy - 0.5) * video.videoHeight * k); })(%f, %f)`

func integrity(pid uint32) string {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return "unknown: " + err.Error()
	}
	defer windows.CloseHandle(h)
	var t windows.Token
	if err := windows.OpenProcessToken(h, windows.TOKEN_QUERY, &t); err != nil {
		return "protected: " + err.Error()
	}
	defer t.Close()
	return fmt.Sprintf("elevated=%v", t.IsElevated())
}

func foreground() string {
	w, _, _ := user32.NewProc("GetForegroundWindow").Call()
	var pid uint32
	user32.NewProc("GetWindowThreadProcessId").Call(w, uintptr(unsafe.Pointer(&pid)))
	return integrity(pid)
}

func runSelfTest() bool {
	exe, _ := os.Executable()
	out := filepath.Join(filepath.Dir(exe), "BSM-Desk-test")
	if len(os.Args) < 3 || os.Args[1] != "role" {
		os.RemoveAll(out)
		os.MkdirAll(out, 0o700)
		b, a := exec.Command(exe, "role", "b"), exec.Command(exe, "role", "a")
		b.Start()
		a.Start()
		b.Wait()
		a.Wait()
		os.WriteFile(filepath.Join(out, "done.txt"), []byte(fmt.Sprint("a: ", a.ProcessState, "\nb: ", b.ProcessState)), 0o600)
		return true
	}
	role := os.Args[2]
	dir := filepath.Join(out, role)
	handlers["test:log"] = handler{"main ask host view", func(a *app, s *session, x args) (any, error) {
		log.Print("[page ", s.kind, "] ", x.str(0))
		return nil, nil
	}}
	handlers["test:rect"] = handler{"host", func(a *app, s *session, x args) (any, error) {
		w := s.win.(*nativeWindow)
		sw, _, _ := pGetSystemMetrics.Call(0)
		sh, _, _ := pGetSystemMetrics.Call(1)
		text := ""
		for i := range 2 {
			var v [2]float64
			x.get(i, &v)
			p := point{int32(v[0]), int32(v[1])}
			user32.NewProc("ClientToScreen").Call(w.hwnd, uintptr(unsafe.Pointer(&p)))
			text += fmt.Sprintf("%f %f ", float64(p.X)/float64(sw-1), float64(p.Y)/float64(sh-1))
		}
		log.Print("places ", text)
		return nil, os.WriteFile(filepath.Join(out, "b.rect"), []byte(text), 0o600)
	}}
	handlers["test:click"] = handler{"view", func(a *app, s *session, args args) (any, error) {
		var x, y float64
		args.get(0, &x)
		args.get(1, &y)
		w := s.win.(*nativeWindow)
		w.do(func() {
			for _, t := range []string{"mouseMoved", "mousePressed", "mouseReleased"} {
				log.Print("page mouse ", t, " ", x, " ", y, " ", w.web.DevTools("Input.dispatchMouseEvent", map[string]any{"type": t, "x": x, "y": y, "button": "left", "clickCount": 1}))
			}
		})
		return nil, nil
	}}
	time.AfterFunc(40*time.Second, func() { log.Print("test over"); os.Exit(0) })
	go drive(role, out)
	runShell(dir, false, false, "")
	return true
}

const probe = `(() => { const v = document.getElementById('video'), o = document.getElementById('over');
 const say = (x) => desk.call('test:log', JSON.stringify(x));
 if (!window.__probe) { window.__probe = 1; window.__seen = {};
  addEventListener('error', (e) => say({ error: e.message })); addEventListener('unhandledrejection', (e) => say({ rejection: String(e.reason) }));
  for (const t of ['pointermove', 'mousedown', 'keydown']) addEventListener(t, (e) => { __seen[t] = (__seen[t] || 0) + 1; __seen.at = [e.clientX, e.clientY, e.target.id || e.target.tagName]; }, true); }
 let r; const q = (f) => { try { return f(); } catch (e) { return String(e); } };
 say({ title: document.getElementById('title')?.textContent, over: o && !o.hidden, video: v && [v.videoWidth, v.videoHeight, v.readyState],
  pc: q(() => peer?.pc.connectionState), ctl: q(() => peer?.ctl.readyState), perms: q(() => perms), can: q(() => can()), seen: __seen, log: document.getElementById('log')?.textContent, text: document.getElementById('text')?.value, control: document.getElementById('control')?.checked,
  area: q(() => { const b = document.getElementById('screen').getBoundingClientRect(); return [b.x, b.y, b.width, b.height, devicePixelRatio]; }) }); })()`

func drive(role, out string) {
	for theApp == nil {
		time.Sleep(100 * time.Millisecond)
	}
	idFile := filepath.Join(out, "b.id")
	started, dialed, moved, asked := false, false, 0, false
	for tick := 0; ; tick++ {
		time.Sleep(time.Second)
		theApp.post(func() {
			a := theApp
			if !started {
				started = true
				if a.input.backend != nil {
					a.input.backend = &spy{inputBackend: a.input.backend}
				}
				log.Print("own process ", integrity(uint32(os.Getpid())))
				if role == "b" {
					os.WriteFile(idFile, []byte(a.id), 0o600)
				}
				return
			}
			if tick%5 == 0 {
				log.Print("front window ", foreground(), ", online ", a.online)
			}
			if role == "b" {
				if len(a.guests) > 0 && a.guests[0].win != nil {
					s := a.guests[0]
					if s.kind == "ask" && !s.accepted {
						s.win.Eval(`document.getElementById('yes')?.click()`)
					} else {
						if !asked {
							asked = true
							log.Printf("accepted, perms %+v", s.perms)
						} else if tick%4 == 0 {
							s.win.Eval(places)
						}
						s.win.Eval(probe)
					}
				}
				return
			}
			if !dialed {
				if id, err := os.ReadFile(idFile); err == nil && tick > 5 {
					dialed = true
					log.Print("connect: ", a.connectTo(strings.TrimSpace(string(id)), "control", ""))
				}
				return
			}
			for s := range a.views {
				if s.win == nil {
					continue
				}
				if s.link == nil {
					s.win.Eval(`document.getElementById('go')?.click()`)
					continue
				}
				s.win.Eval(probe)
				if !s.accepted || tick%3 != 0 || moved > 6 {
					continue
				}
				data, err := os.ReadFile(filepath.Join(out, "b.rect"))
				if err != nil {
					continue
				}
				moved++
				var tx, ty, cx, cy float64
				fmt.Sscan(string(data), &tx, &ty, &cx, &cy)
				w := s.win.(*nativeWindow)
				switch moved {
				case 1:
					w.Eval(fmt.Sprintf(click, tx, ty))
				case 2:
					w.do(func() {
						for _, k := range []string{"KeyB", "KeyS", "KeyM"} {
							for _, t := range []string{"rawKeyDown", "keyUp"} {
								w.web.DevTools("Input.dispatchKeyEvent", map[string]any{"type": t, "code": k, "key": strings.ToLower(k[3:]), "windowsVirtualKeyCode": int(k[3])})
							}
						}
					})
				case 3:
					w.Eval(fmt.Sprintf(click, cx, cy))
				}
			}
		})
	}
}
