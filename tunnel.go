package main

// Tunnels: a program on the visitor's computer connects to a port of its own
// computer, and comes out at an address the controlled computer can reach. The
// pages only pass messages on between the two ends; see ui/tunnel.js.

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/coder/websocket"
)

const (
	tunnelWindow = 512 << 10 // bytes on the way that the other end hasn't taken yet
	maxCalls     = 64        // connections at once
)

type tunnels struct {
	open  map[int]net.Listener
	last  int
	calls map[string]net.Conn // accepted, waiting for the page to pick them up
	live  map[net.Conn]bool
}

func validAddress(host string, port int) (string, bool) {
	ok := host != "" && len(host) <= 253 && port > 0 && port < 65536
	for _, c := range host {
		ok = ok && (c == '.' || c == '-' || c == ':' || c == '_' || c >= '0' && c <= '9' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z')
	}
	return net.JoinHostPort(host, strconv.Itoa(port)), ok
}

// openTunnel listens on this computer only and returns the port and a number to close it with.
func (a *app) openTunnel(s *session, host string, port, local int) (map[string]any, error) {
	to, ok := validAddress(host, port)
	if !ok || local < 0 || local > 65535 {
		return nil, errors.New("address")
	}
	if !s.accepted || s.mode != "control" || len(s.tun.open) >= 20 {
		return nil, errNotAllowed
	}
	ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(local)))
	if err != nil {
		return nil, errors.New("port")
	}
	if s.tun.open == nil {
		s.tun = tunnels{open: map[int]net.Listener{}, calls: map[string]net.Conn{}, live: map[net.Conn]bool{}}
	}
	s.tun.last++
	id := s.tun.last
	s.tun.open[id] = ln
	log.Printf("tunnel from %s to %s", ln.Addr(), to)
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			a.post(func() { a.tunnelCall(s, c, to) })
		}
	}()
	return map[string]any{"id": id, "local": ln.Addr().(*net.TCPAddr).Port, "to": to}, nil
}

func (a *app) tunnelCall(s *session, c net.Conn, to string) {
	if !s.accepted || s.tun.calls == nil || len(s.tun.calls)+len(s.tun.live) >= maxCalls {
		c.Close()
		return
	}
	key := randomHex(16)
	s.tun.calls[key] = c
	s.push("tunnel-call", map[string]any{"key": key, "to": to})
	time.AfterFunc(20*time.Second, func() {
		a.post(func() {
			if s.tun.calls[key] == c {
				delete(s.tun.calls, key)
				c.Close()
			}
		})
	})
}

func (s *session) closeTunnels() {
	for _, ln := range s.tun.open {
		ln.Close()
	}
	for _, c := range s.tun.calls {
		c.Close()
	}
	for c := range s.tun.live {
		c.Close()
	}
	s.tun = tunnels{}
}

// serveTunnel joins one connection to the page's socket: at the visitor one
// that a program here made, at the controlled computer a new one.
func (a *app) serveTunnel(rw http.ResponseWriter, r *http.Request, s *session) {
	on := func(f func()) { done := make(chan struct{}); a.post(func() { f(); close(done) }); <-done }
	var c net.Conn
	may := false
	to := r.URL.Query().Get("to")
	on(func() {
		if s.kind == "view" {
			key := r.URL.Query().Get("call")
			c = s.tun.calls[key]
			delete(s.tun.calls, key)
			may = c != nil
		} else {
			may = s.kind == "host" && a.incoming == s && s.accepted && s.perms.Tunnel && len(s.tun.live) < maxCalls
		}
	})
	if !may {
		http.Error(rw, "not allowed", http.StatusForbidden)
		return
	}
	if c == nil {
		host, port, err := net.SplitHostPort(to)
		n, _ := strconv.Atoi(port)
		if _, ok := validAddress(host, n); err != nil || !ok {
			http.Error(rw, "address", http.StatusBadRequest)
			return
		}
		if c, err = net.DialTimeout("tcp", to, 10*time.Second); err != nil {
			log.Print("tunnel: ", err)
			http.Error(rw, "unreachable", http.StatusBadGateway)
			return
		}
	}
	defer c.Close()
	on(func() {
		if may = s.accepted; may { // the session may have ended meanwhile
			if s.tun.live == nil {
				s.tun.live = map[net.Conn]bool{}
			}
			s.tun.live[c] = true
		}
	})
	defer a.post(func() { delete(s.tun.live, c) })
	ws, err := websocket.Accept(rw, r, nil)
	if err != nil || !may {
		return
	}
	defer ws.CloseNow()
	ws.SetReadLimit(1 << 20)
	join(ws, c)
}

// join carries bytes both ways. Text messages between the ends are "a" and a
// number for bytes taken, and "e" for the end of one direction.
func join(ws *websocket.Conn, c net.Conn) {
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	context.AfterFunc(ctx, func() { c.Close() })
	var mu sync.Mutex
	free := tunnelWindow
	more := make(chan struct{}, 1)
	var both sync.WaitGroup
	both.Add(2)
	go func() { // from the program
		defer both.Done()
		buf := make([]byte, 16<<10)
		for {
			n, err := c.Read(buf)
			for n > 0 {
				mu.Lock()
				ok := free >= n
				if ok {
					free -= n
				}
				mu.Unlock()
				if ok {
					break
				}
				select {
				case <-more:
				case <-ctx.Done():
					return
				}
			}
			if n > 0 && ws.Write(ctx, websocket.MessageBinary, buf[:n]) != nil {
				stop()
				return
			}
			if err != nil {
				if ws.Write(ctx, websocket.MessageText, []byte("e")) != nil {
					stop()
				}
				return
			}
		}
	}()
	go func() { // to the program
		ended := false
		defer func() {
			if !ended {
				both.Done()
			}
			stop()
		}()
		for {
			kind, b, err := ws.Read(ctx)
			if err != nil {
				return
			}
			if kind == websocket.MessageBinary {
				if _, err := c.Write(b); err != nil {
					return
				}
				if ws.Write(ctx, websocket.MessageText, []byte("a"+strconv.Itoa(len(b)))) != nil {
					return
				}
			} else if string(b) == "e" && !ended {
				ended = true
				if t, ok := c.(*net.TCPConn); ok {
					t.CloseWrite()
				}
				both.Done()
			} else if len(b) > 1 && b[0] == 'a' {
				n, _ := strconv.Atoi(string(b[1:]))
				mu.Lock()
				free = min(tunnelWindow, free+max(0, n))
				mu.Unlock()
				select {
				case more <- struct{}{}:
				default:
				}
			}
		}
	}()
	both.Wait()
	ws.Close(websocket.StatusNormalClosure, "")
}
