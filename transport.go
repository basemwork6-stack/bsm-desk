package main

import (
	"context"
	"encoding/json"
	"log"
	"net"
	"net/url"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// serverTransport carries messages through the numbers server.
type serverTransport struct {
	url, id string
	onMsg   func(wireMsg)
	onState func(online bool, ice []any, f *failure)
	absent  func(id string) // the server knows no such device now
	cancel  context.CancelFunc
	mu      sync.Mutex
	conn    *websocket.Conn
}

func newServerTransport(url, id string, onMsg func(wireMsg), onState func(bool, []any, *failure), absent func(string)) *serverTransport {
	ctx, cancel := context.WithCancel(context.Background())
	t := &serverTransport{url: url, id: id, onMsg: onMsg, onState: onState, absent: absent, cancel: cancel}
	go t.run(ctx)
	return t
}

func (t *serverTransport) run(ctx context.Context) {
	delay, last := time.Second, ""
	for ctx.Err() == nil {
		welcomed, f := t.session(ctx)
		if welcomed {
			delay = time.Second
		}
		if ctx.Err() != nil {
			return
		}
		if f != nil && f.Why+f.Detail != last {
			last = f.Why + f.Detail
			log.Printf("server not reached (%s):\n%s", f.Why, f.Detail)
		}
		t.onState(false, nil, f)
		select {
		case <-time.After(delay):
		case <-ctx.Done():
		}
		delay = min(delay*2, 30*time.Second)
	}
}

// session reports whether the server accepted this device before the connection ended.
func (t *serverTransport) session(ctx context.Context) (welcomed bool, f *failure) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	c, f := dialServer(ctx, t.address())
	if c == nil {
		return false, f
	}
	defer c.CloseNow()
	c.SetReadLimit(256 << 10)
	defer func() { t.mu.Lock(); t.conn = nil; t.mu.Unlock() }()
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-time.After(25 * time.Second):
			}
			pctx, pcancel := context.WithTimeout(ctx, 10*time.Second)
			err := c.Ping(pctx)
			pcancel()
			if err != nil {
				cancel()
				return
			}
		}
	}()
	for {
		_, data, err := c.Read(ctx)
		if err != nil {
			return
		}
		var in struct {
			Op  string  `json:"op"`
			Ice []any   `json:"ice"`
			Msg wireMsg `json:"msg"`
			To  string  `json:"to"`
		}
		if json.Unmarshal(data, &in) != nil {
			continue
		}
		switch in.Op {
		case "welcome":
			welcomed = true
			t.mu.Lock()
			t.conn = c
			t.mu.Unlock()
			t.onState(true, in.Ice, nil)
		case "msg":
			go t.onMsg(in.Msg)
		case "absent":
			t.absent(in.To)
		}
	}
}

// address adds the device number, by which the server files the connection.
func (t *serverTransport) address() string {
	u, err := url.Parse(t.url)
	if err != nil {
		return t.url
	}
	q := u.Query()
	q.Set("id", t.id)
	u.RawQuery = q.Encode()
	return u.String()
}

func (t *serverTransport) write(ctx context.Context, c *websocket.Conn, v any) error {
	data, _ := json.Marshal(v)
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	return c.Write(ctx, websocket.MessageText, data)
}

func (t *serverTransport) Send(to string, m wireMsg) {
	t.mu.Lock()
	c := t.conn
	t.mu.Unlock()
	if c != nil {
		go t.write(context.Background(), c, map[string]any{"op": "send", "to": to, "msg": m})
	}
}

func (t *serverTransport) Stop() { t.cancel() }

// lanTransport finds devices on the same network without any server: it asks
// for the number by broadcast, then talks to the address that answered.
const (
	lanPort  = 48377
	lanPorts = 4 // more than one copy may run on a computer
	lanChunk = 1100
)

type lanPacket struct {
	V    int    `json:"bsm"`
	From string `json:"f"`
	To   string `json:"t"`
	ID   string `json:"i"`
	Part int    `json:"p"`
	Of   int    `json:"o"`
	Data []byte `json:"d"`
}

type lanPartial struct {
	parts [][]byte
	left  int
	at    time.Time
	done  bool
}

type lanTransport struct {
	id    string
	conn  *net.UDPConn
	onMsg func(wireMsg)
	mu    sync.Mutex
	peers map[string]*net.UDPAddr
	parts map[string]*lanPartial
}

func newLanTransport(id string, onMsg func(wireMsg)) *lanTransport {
	t := &lanTransport{id: id, onMsg: onMsg, peers: map[string]*net.UDPAddr{}, parts: map[string]*lanPartial{}}
	for i := 0; i < lanPorts && t.conn == nil; i++ {
		if c, err := net.ListenUDP("udp4", &net.UDPAddr{Port: lanPort + i}); err == nil {
			t.conn = c
		}
	}
	if t.conn != nil {
		go t.read()
	}
	return t
}

func (t *lanTransport) read() {
	buf := make([]byte, 4096)
	for {
		n, addr, err := t.conn.ReadFromUDP(buf)
		if err != nil {
			// Windows reports an earlier send's failure here; the socket still works
			time.Sleep(20 * time.Millisecond)
			continue
		}
		var p lanPacket
		if json.Unmarshal(buf[:n], &p) != nil || p.V != 1 || p.To != t.id || p.From == t.id ||
			!reID.MatchString(p.From) || !reHex32.MatchString(p.ID) || p.Of < 1 || p.Of > 64 || p.Part < 0 || p.Part >= p.Of {
			continue
		}
		if data := t.collect(p, addr); data != nil {
			var m wireMsg
			if json.Unmarshal(data, &m) == nil {
				go t.onMsg(m)
			}
		}
	}
}

func (t *lanTransport) collect(p lanPacket, addr *net.UDPAddr) []byte {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := time.Now()
	key := p.From + p.ID
	s := t.parts[key]
	if s == nil {
		for k, old := range t.parts {
			if now.Sub(old.at) > 20*time.Second {
				delete(t.parts, k)
			}
		}
		if len(t.parts) > 500 {
			return nil
		}
		s = &lanPartial{parts: make([][]byte, p.Of), left: p.Of, at: now}
		t.parts[key] = s
	}
	if s.done || len(s.parts) != p.Of || s.parts[p.Part] != nil {
		return nil
	}
	s.parts[p.Part] = append([]byte{}, p.Data...)
	if s.left--; s.left > 0 {
		return nil
	}
	if len(t.peers) > 1000 {
		clear(t.peers)
	}
	t.peers[p.From] = addr
	var all []byte
	for _, d := range s.parts {
		all = append(all, d...)
	}
	s.done = true
	return all
}

// moreBroadcast adds this network's broadcast address where a program may not
// list the network cards itself, as on Android.
var moreBroadcast = func() []net.IP { return nil }

func broadcastAddrs() []*net.UDPAddr {
	ips := append([]net.IP{net.IPv4bcast, net.IPv4(127, 0, 0, 1)}, moreBroadcast()...)
	ifs, _ := net.Interfaces()
	for _, i := range ifs {
		if i.Flags&(net.FlagUp|net.FlagBroadcast) != net.FlagUp|net.FlagBroadcast {
			continue
		}
		addrs, _ := i.Addrs()
		for _, a := range addrs {
			n, ok := a.(*net.IPNet)
			if !ok || n.IP.To4() == nil {
				continue
			}
			ip := append(net.IP{}, n.IP.To4()...)
			mask := n.Mask[len(n.Mask)-4:]
			for k := range ip {
				ip[k] |= ^mask[k]
			}
			ips = append(ips, ip)
		}
	}
	var out []*net.UDPAddr
	for _, ip := range ips {
		for p := range lanPorts {
			out = append(out, &net.UDPAddr{IP: ip, Port: lanPort + p})
		}
	}
	return out
}

func (t *lanTransport) Send(to string, m wireMsg) {
	if t.conn == nil {
		return
	}
	t.mu.Lock()
	addr := t.peers[to]
	t.mu.Unlock()
	var dst []*net.UDPAddr
	if m.T == "hello" {
		dst = broadcastAddrs()
	} else if addr != nil {
		dst = []*net.UDPAddr{addr}
	} else {
		return
	}
	data, _ := json.Marshal(m)
	of := (len(data) + lanChunk - 1) / lanChunk
	id := randomHex(16)
	go func() {
		// UDP may lose packets; the other side drops the repeats
		for try := range 3 {
			for i := range of {
				pkt, _ := json.Marshal(lanPacket{1, t.id, to, id, i, of, data[i*lanChunk : min(len(data), (i+1)*lanChunk)]})
				for _, a := range dst {
					t.conn.WriteToUDP(pkt, a)
				}
			}
			time.Sleep(time.Duration(80*(try+1)) * time.Millisecond)
		}
	}()
}
