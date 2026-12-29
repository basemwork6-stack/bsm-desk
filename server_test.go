package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestParseProxy(t *testing.T) {
	for in, want := range map[string]string{
		"": "", "10.0.0.1:8080": "http://10.0.0.1:8080", "http=a:1;https=b:2": "http://b:2",
		"http://p.local:3128": "http://p.local:3128", "socks=s:1080": "socks5://s:1080", "nonsense": "",
	} {
		got := ""
		if u := parseProxy(in); u != nil {
			got = u.String()
		}
		if got != want {
			t.Errorf("%q: %q, want %q", in, got, want)
		}
	}
}

func onlyWays(t *testing.T, checks ...string) {
	wasWays, wasChecks, wasNames := ways, internetChecks, nameServers
	internetChecks, nameServers, goodWay = checks, nil, 0
	t.Cleanup(func() { ways, internetChecks, nameServers, goodWay = wasWays, wasChecks, wasNames, 0 })
}

func TestWhyNoServer(t *testing.T) {
	ok := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {}))
	defer ok.Close()
	refuses := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) { http.Error(rw, "", 503) }))
	defer refuses.Close()
	foreign := httptest.NewTLSServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {}))
	defer foreign.Close()
	const closed = "ws://127.0.0.1:1/"
	for _, c := range []struct{ address, check, want string }{
		{closed, "http://127.0.0.1:1/", "internet"},
		{closed, ok.URL, "blocked"},
		{"ws" + strings.TrimPrefix(refuses.URL, "http"), ok.URL, "server"},
		{"ws" + strings.TrimPrefix(foreign.URL, "http"), ok.URL, "filter"},
	} {
		onlyWays(t, c.check)
		conn, f := dialServer(context.Background(), c.address)
		if conn != nil || f.Why != c.want {
			t.Errorf("%s: %+v, want %s", c.address, f, c.want)
		}
	}
}

// A network whose own name server gives no or a wrong address
func TestOtherNames(t *testing.T) {
	onlyWays(t)
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		if c, err := websocket.Accept(rw, r, nil); err == nil {
			c.Close(websocket.StatusNormalClosure, "")
		}
	}))
	defer srv.Close()
	names := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		json.NewEncoder(rw).Encode(map[string]any{"Answer": []any{map[string]any{"type": 5, "data": "x.invalid"}, map[string]any{"type": 1, "data": "127.0.0.1"}}})
	}))
	defer names.Close()
	nameServers = []string{"http://127.0.0.1:1/", names.URL}
	u, _ := url.Parse(srv.URL)
	c, f := dialServer(context.Background(), "ws://numbers.invalid:"+u.Port()+"/")
	if c == nil {
		t.Fatal(f)
	}
	c.CloseNow()
	if goodWay != 2 {
		t.Fatal("the way that worked is not remembered")
	}
}

// Two relays through a small stand-in for the server
func TestRelay(t *testing.T) {
	onlyWays(t)
	conns := make(chan *websocket.Conn, 2)
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(rw, r, nil)
		if err != nil {
			return
		}
		c.SetReadLimit(1 << 20)
		conns <- c
		<-r.Context().Done()
	}))
	defer srv.Close()
	address := "ws" + strings.TrimPrefix(srv.URL, "http")
	a, b := newRelay(address), newRelay(address)
	defer a.close()
	defer b.close()
	x, y := <-conns, <-conns
	pipe := func(from, to *websocket.Conn) {
		for {
			k, d, err := from.Read(context.Background())
			if err != nil {
				return
			}
			to.Write(context.Background(), k, d)
		}
	}
	go pipe(x, y)
	go pipe(y, x)
	page := func(r *relay) (*net.UDPConn, *net.UDPAddr) {
		list, err := r.candidates(0)
		if err != nil || len(list) == 0 {
			t.Fatal(list, err)
		}
		f := strings.Fields(list[len(list)-1])
		to, _ := net.ResolveUDPAddr("udp4", f[4]+":"+f[5])
		c, _ := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
		c.SetDeadline(time.Now().Add(5 * time.Second))
		return c, to
	}
	pa, toA := page(a)
	pb, toB := page(b)
	pa.WriteToUDP([]byte("early"), toA) // before the other page has said anything
	time.Sleep(200 * time.Millisecond)
	pb.WriteToUDP([]byte("hello"), toB)
	buf := make([]byte, 100)
	if n, from, err := pb.ReadFromUDP(buf); err != nil || string(buf[:n]) != "early" || from.Port != toB.Port {
		t.Fatal(string(buf[:n]), from, err)
	}
	if n, _, err := pa.ReadFromUDP(buf); err != nil || string(buf[:n]) != "hello" {
		t.Fatal(string(buf[:n]), err)
	}
}
