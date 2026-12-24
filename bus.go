package main

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// bus carries everything between a page and the program over a socket of its
// own. It must not go through the page's window: while a mouse button is held
// on a window's title bar Windows stops that window's thread, and when the
// button is held from the other computer its release has to come in this way.
type bus struct {
	mu    sync.Mutex
	conn  *busConn
	early [][]byte // events from before the page was ready
}

type busConn struct{ out chan []byte }

func (c *busConn) send(v any) {
	data, _ := json.Marshal(v)
	select {
	case c.out <- data:
	default: // the page has stopped reading
	}
}

func (b *bus) push(event string, data any) {
	b.mu.Lock()
	defer b.mu.Unlock()
	v := map[string]any{"e": event, "d": data}
	if b.conn != nil {
		b.conn.send(v)
	} else if len(b.early) < 1000 {
		raw, _ := json.Marshal(v)
		b.early = append(b.early, raw)
	}
}

func (a *app) serveBus(rw http.ResponseWriter, r *http.Request, s *session) {
	ws, err := websocket.Accept(rw, r, nil) // only pages from this same address
	if err != nil {
		return
	}
	defer ws.CloseNow()
	ws.SetReadLimit(1 << 20)
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	c := &busConn{out: make(chan []byte, 4096)}
	s.bus.mu.Lock()
	for _, raw := range s.bus.early {
		c.out <- raw
	}
	s.bus.early, s.bus.conn = nil, c
	s.bus.mu.Unlock()
	defer func() {
		s.bus.mu.Lock()
		if s.bus.conn == c {
			s.bus.conn = nil
		}
		s.bus.mu.Unlock()
	}()
	go func() {
		defer stop()
		for {
			select {
			case raw := <-c.out:
				wctx, done := context.WithTimeout(ctx, 30*time.Second)
				err := ws.Write(wctx, websocket.MessageText, raw)
				done()
				if err != nil {
					return
				}
			case <-ctx.Done():
				return
			}
		}
	}()
	for {
		_, raw, err := ws.Read(ctx)
		if err != nil {
			return
		}
		a.post(func() { a.dispatch(s, raw, c.send) })
	}
}
