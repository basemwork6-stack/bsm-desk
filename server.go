package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math/rand/v2"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// Some networks give wrong answers for names, or let programs out only through
// a proxy. So the server is tried in several ways, the last good one first.
// Every way checks the server's certificate as usual.

type way struct {
	name   string
	client func(ctx context.Context, u *url.URL) (*http.Client, error) // nil without an error: not for this computer
}

var ways = []way{
	{"direct", func(context.Context, *url.URL) (*http.Client, error) {
		return wayClient(http.ProxyFromEnvironment, nil), nil
	}},
	{"proxy", func(_ context.Context, u *url.URL) (*http.Client, error) {
		p := systemProxy("https://" + u.Host + "/")
		if p == nil {
			return nil, nil
		}
		return wayClient(http.ProxyURL(p), nil), nil
	}},
	{"other names", func(ctx context.Context, u *url.URL) (*http.Client, error) {
		if net.ParseIP(u.Hostname()) != nil || u.Hostname() == "localhost" {
			return nil, nil
		}
		ips, err := lookupHTTPS(ctx, u.Hostname())
		if err != nil {
			return nil, err
		}
		return wayClient(nil, ips), nil
	}},
}

func wayClient(proxy func(*http.Request) (*url.URL, error), ips []string) *http.Client {
	t := &http.Transport{Proxy: proxy, TLSHandshakeTimeout: 10 * time.Second, DisableKeepAlives: true}
	if len(ips) > 0 {
		t.DialContext = func(ctx context.Context, network, addr string) (c net.Conn, err error) {
			_, port, _ := net.SplitHostPort(addr)
			d := net.Dialer{Timeout: 5 * time.Second}
			for _, ip := range ips {
				if c, err = d.DialContext(ctx, network, net.JoinHostPort(ip, port)); err == nil {
					return c, nil
				}
			}
			return nil, err
		}
	}
	return &http.Client{Transport: t}
}

// parseProxy reads "host:port" or "http=host:port;https=host:port;socks=host:port".
func parseProxy(s string) *url.URL {
	found := map[string]string{}
	for _, p := range strings.FieldsFunc(s, func(r rune) bool { return r == ';' || r == ' ' }) {
		kind, host, ok := strings.Cut(p, "=")
		if !ok {
			kind, host = "https", p
		}
		host = host[strings.LastIndex(host, "/")+1:]
		if _, _, err := net.SplitHostPort(host); err == nil && found[strings.ToLower(kind)] == "" {
			found[strings.ToLower(kind)] = host
		}
	}
	for _, k := range []string{"https", "http"} {
		if found[k] != "" {
			return &url.URL{Scheme: "http", Host: found[k]}
		}
	}
	if found["socks"] != "" {
		return &url.URL{Scheme: "socks5", Host: found["socks"]}
	}
	return nil
}

// Public name servers that answer over HTTPS and need no name lookup themselves.
var nameServers = []string{"https://1.1.1.1/dns-query", "https://8.8.8.8/resolve", "https://9.9.9.9:5053/dns-query"}

func lookupHTTPS(ctx context.Context, host string) ([]string, error) {
	var last error
	for _, s := range nameServers {
		ips, err := askNames(ctx, s, host)
		if err == nil && len(ips) > 0 {
			rand.Shuffle(len(ips), func(i, j int) { ips[i], ips[j] = ips[j], ips[i] })
			return ips, nil
		}
		last = err
	}
	return nil, fmt.Errorf("names over https: %w", last)
}

func askNames(ctx context.Context, server, host string) (ips []string, err error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	r, err := http.NewRequestWithContext(ctx, "GET", server+"?type=A&name="+url.QueryEscape(host), nil)
	if err != nil {
		return nil, err
	}
	r.Header.Set("Accept", "application/dns-json")
	res, err := http.DefaultClient.Do(r)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	var got struct {
		Answer []struct {
			Type int
			Data string
		}
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, res.Body, 64<<10)).Decode(&got); err != nil {
		return nil, err
	}
	for _, a := range got.Answer {
		if a.Type == 1 && net.ParseIP(a.Data) != nil {
			ips = append(ips, a.Data)
		}
	}
	if len(ips) == 0 {
		return nil, errors.New("no address")
	}
	return ips, nil
}

var (
	goodMu  sync.Mutex
	goodWay int
)

// dialServer opens a connection to the numbers server, or says why it can't.
func dialServer(ctx context.Context, address string) (*websocket.Conn, *failure) {
	u, err := url.Parse(address)
	if err != nil {
		return nil, &failure{Why: "server", Detail: err.Error()}
	}
	goodMu.Lock()
	first := goodWay
	goodMu.Unlock()
	f := &failure{}
	for n := range ways {
		i := (first + n) % len(ways)
		wctx, cancel := context.WithTimeout(ctx, 15*time.Second)
		client, err := ways[i].client(wctx, u)
		if client != nil {
			var c *websocket.Conn
			var res *http.Response
			if c, res, err = websocket.Dial(wctx, address, &websocket.DialOptions{HTTPClient: client}); err == nil {
				cancel()
				goodMu.Lock()
				goodWay = i
				goodMu.Unlock()
				if i != 0 {
					log.Print("server reached by: ", ways[i].name)
				}
				return c, nil
			}
			f.see(err, res)
		}
		cancel()
		if err != nil {
			f.Detail += ways[i].name + ": " + strings.ReplaceAll(err.Error(), u.RawQuery, "…") + "\n"
		}
		if ctx.Err() != nil {
			break
		}
	}
	f.judge(ctx)
	return nil, f
}

// failure is why the server can't be reached.
type failure struct {
	Why    string // internet, clock, filter, proxy, server, blocked
	Detail string

	expired, foreign bool
	status           int
}

func (f *failure) see(err error, res *http.Response) {
	if res != nil && res.StatusCode != 0 {
		f.status = res.StatusCode
	}
	var invalid x509.CertificateInvalidError
	var unknown x509.UnknownAuthorityError
	var name x509.HostnameError
	var check *tls.CertificateVerificationError
	switch {
	case errors.As(err, &invalid) && invalid.Reason == x509.Expired:
		f.expired = true
	case errors.As(err, &unknown), errors.As(err, &name), errors.As(err, &check):
		f.foreign = true
	case strings.Contains(err.Error(), "Proxy Authentication Required"):
		f.status = http.StatusProxyAuthRequired
	}
}

// Pages that computers and phones use themselves to see whether there is internet.
var internetChecks = []string{"http://www.msftconnecttest.com/connecttest.txt", "http://connectivitycheck.gstatic.com/generate_204"}

func (f *failure) judge(ctx context.Context) {
	reached := false
	var off time.Duration
	client := http.Client{Timeout: 6 * time.Second}
	for _, p := range internetChecks {
		r, _ := http.NewRequestWithContext(ctx, "GET", p, nil)
		res, err := client.Do(r)
		if err != nil {
			continue
		}
		res.Body.Close()
		reached = true
		if at, err := http.ParseTime(res.Header.Get("Date")); err == nil {
			off = time.Since(at).Abs()
		}
		break
	}
	switch {
	case f.expired && (off > time.Hour || !reached):
		f.Why = "clock"
	case f.status == http.StatusProxyAuthRequired:
		f.Why = "proxy"
	case f.expired, f.foreign:
		f.Why = "filter"
	case f.status != 0:
		f.Why = "server"
		f.Detail += fmt.Sprintf("status %d\n", f.status)
	case !reached:
		f.Why = "internet"
	default:
		f.Why = "blocked"
	}
}
