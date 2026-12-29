package main

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"log"
	"net"
	"net/url"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// When two networks allow no direct path, the session goes through the numbers
// server. The page only knows direct connections, so this program stands beside
// it as one more address of the other device: a local port whose packets are
// carried to the same port of the program on the other side, and handed to the
// page there. The pages encrypt everything between themselves, so neither the
// server nor this code can read it.
type relay struct {
	cancel context.CancelFunc
	out    chan []byte
	mu     sync.Mutex
	ports  map[byte]*relayPort
}

type relayPort struct {
	conn *net.UDPConn
	page *net.UDPAddr // where the page's packets come from
	last time.Time
	held [][]byte // came before the page was heard
}

const relayQueue = 400 // packets; more are dropped, which tells the page to send less

var errNoRelay = errors.New("no relay")

func relayAddress(server, token, id string) string {
	u, err := url.Parse(server)
	if err != nil {
		return server
	}
	u.RawQuery = url.Values{"relay": {token}, "id": {id}}.Encode()
	return u.String()
}

func newRelay(address string) *relay {
	ctx, cancel := context.WithCancel(context.Background())
	r := &relay{cancel: cancel, out: make(chan []byte, relayQueue), ports: map[byte]*relayPort{}}
	go r.run(ctx, address)
	return r
}

func (r *relay) close() {
	r.cancel()
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, p := range r.ports {
		p.conn.Close()
	}
	clear(r.ports)
}

// candidates opens the port of one connection of the page (0 is the session, 1 a
// further screen) and gives its addresses in the form the page needs.
func (r *relay) candidates(ch byte) ([]string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p := r.ports[ch]
	if p == nil {
		c, err := net.ListenUDP("udp4", nil)
		if err != nil {
			return nil, err
		}
		c.SetReadBuffer(1 << 20)
		p = &relayPort{conn: c}
		r.ports[ch] = p
		go r.fromPage(ch, p)
	}
	p.page, p.held = nil, nil // it may be a new connection of the page
	port := p.conn.LocalAddr().(*net.UDPAddr).Port
	var list []string
	for i, ip := range append(ownAddress(), "127.0.0.1") {
		list = append(list, fmt.Sprintf("candidate:%d 1 udp %d %s %d typ relay raddr 0.0.0.0 rport 0", 900+i, 1000-i, ip, port))
	}
	return list, nil
}

// ownAddress is this computer's address on the way to the internet. Nothing is sent.
func ownAddress() []string {
	c, err := net.Dial("udp4", "192.0.2.1:9")
	if err != nil {
		return nil
	}
	defer c.Close()
	return []string{c.LocalAddr().(*net.UDPAddr).IP.String()}
}

func (r *relay) fromPage(ch byte, p *relayPort) {
	buf := make([]byte, 2048)
	for {
		n, from, err := p.conn.ReadFromUDP(buf)
		if errors.Is(err, net.ErrClosed) {
			return
		} else if err != nil {
			time.Sleep(5 * time.Millisecond) // Windows reports an earlier send's failure here
			continue
		}
		r.mu.Lock()
		// The page tries from each of its own addresses. One is enough, and only
		// one can get the answers.
		if p.page == nil || time.Since(p.last) > 3*time.Second {
			p.page = from
		}
		same := p.page.Port == from.Port && p.page.IP.Equal(from.IP)
		held := p.held
		if same {
			p.last, p.held = time.Now(), nil
		}
		r.mu.Unlock()
		if !same {
			continue
		}
		for _, h := range held {
			p.conn.WriteToUDP(h, from)
		}
		rec := make([]byte, 3+n)
		rec[0] = ch
		binary.BigEndian.PutUint16(rec[1:], uint16(n))
		copy(rec[3:], buf[:n])
		select {
		case r.out <- rec:
		default:
		}
	}
}

func (r *relay) toPage(data []byte) {
	for len(data) >= 3 {
		n := int(binary.BigEndian.Uint16(data[1:]))
		if len(data) < 3+n {
			return
		}
		ch, body := data[0], data[3:3+n]
		data = data[3+n:]
		r.mu.Lock()
		p := r.ports[ch]
		var to *net.UDPAddr
		if p != nil {
			if to = p.page; to == nil && len(p.held) < 20 {
				p.held = append(p.held, body)
			}
		}
		r.mu.Unlock()
		if to != nil {
			p.conn.WriteToUDP(body, to)
		}
	}
}

func (r *relay) run(ctx context.Context, address string) {
	delay := time.Second
	for ctx.Err() == nil {
		c, f := dialServer(ctx, address)
		if c == nil {
			log.Printf("relay: %s\n%s", f.Why, f.Detail)
		} else {
			start := time.Now()
			err := r.carry(ctx, c)
			if websocket.CloseStatus(err) == 4001 { // the free share of today is used up
				log.Print("relay: today's share is used up")
				return
			}
			if time.Since(start) > 20*time.Second {
				delay = time.Second
			}
		}
		select {
		case <-ctx.Done():
		case <-time.After(delay):
		}
		delay = min(delay*2, 15*time.Second)
	}
}

func (r *relay) carry(ctx context.Context, c *websocket.Conn) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer c.CloseNow()
	c.SetReadLimit(256 << 10)
	log.Print("relay: open")
	go func() {
		defer cancel()
		for {
			var msg []byte
			select {
			case <-ctx.Done():
				return
			case msg = <-r.out:
			}
			// The server counts messages, not bytes, so packets travel together
			wait := time.After(8 * time.Millisecond)
		gather:
			for len(msg) < 48<<10 {
				select {
				case more := <-r.out:
					msg = append(msg, more...)
				case <-wait:
					break gather
				}
			}
			wctx, done := context.WithTimeout(ctx, 10*time.Second)
			err := c.Write(wctx, websocket.MessageBinary, msg)
			done()
			if err != nil {
				return
			}
		}
	}()
	for {
		kind, data, err := c.Read(ctx)
		if err != nil {
			return err
		}
		if kind == websocket.MessageBinary {
			r.toPage(data)
		}
	}
}

// relayFor gives a session's relay addresses, once it turned out to need them.
func (a *app) relayFor(s *session, ch byte) (any, error) {
	if !s.accepted || s.relayToken == "" || a.serverURL() == "" {
		return nil, errNoRelay
	}
	if s.relay == nil {
		log.Print("no direct path yet, trying through the server")
		s.relay = newRelay(relayAddress(a.serverURL(), s.relayToken, a.id))
	}
	return s.relay.candidates(ch)
}
