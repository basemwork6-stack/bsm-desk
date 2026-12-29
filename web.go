package main

import (
	"embed"
	"encoding/json"
	"io/fs"
	"net"
	"net/http"
	"os"
	"strings"
	"time"
)

//go:embed ui
var uiFiles embed.FS

// webServer gives the pages to this computer's own windows only: every address
// starts with the window's secret token.
type webServer struct{ addr string }

func (w *webServer) url(token, file string) string {
	return "http://" + w.addr + "/" + token + "/" + file
}

func startWeb(a *app) (*webServer, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	root, _ := fs.Sub(uiFiles, "ui")
	static := http.FileServerFS(root)
	srv := &http.Server{ReadHeaderTimeout: 10 * time.Second, Handler: http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		token, rest, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/"), "/")
		v, ok := a.tokens.Load(token)
		if !ok {
			http.NotFound(rw, r)
			return
		}
		rw.Header().Set("Cache-Control", "no-store")
		rw.Header().Set("X-Content-Type-Options", "nosniff")
		if id, isFile := strings.CutPrefix(rest, "file/"); isFile && r.Method == http.MethodPost {
			s := v.(*session)
			var files *receiver
			done := make(chan struct{})
			a.post(func() {
				if s.allowed(canFiles) {
					files = s.files
				}
				close(done)
			})
			<-done
			if files == nil {
				http.Error(rw, "not allowed", http.StatusForbidden)
				return
			}
			got, err := files.write(id, http.MaxBytesReader(rw, r.Body, 1<<20))
			if err != nil {
				http.Error(rw, err.Error(), http.StatusBadRequest)
				return
			}
			json.NewEncoder(rw).Encode(got)
			return
		}
		if rest == "rec" && r.Method == http.MethodPost {
			var f *os.File
			done := make(chan struct{})
			a.post(func() { f = v.(*session).rec; close(done) })
			<-done
			if err := appendRecord(f, http.MaxBytesReader(rw, r.Body, 64<<20)); err != nil {
				http.Error(rw, err.Error(), http.StatusForbidden)
			}
			return
		}
		if rest == "bus" {
			a.serveBus(rw, r, v.(*session))
			return
		}
		if rest == "picture" {
			a.servePicture(rw, r, v.(*session))
			return
		}
		if rest == "give" {
			a.serveGiven(rw, r, v.(*session))
			return
		}
		if rest == "tunnel" {
			a.serveTunnel(rw, r, v.(*session))
			return
		}
		if rest == "shot" && r.Method == http.MethodPost {
			name, err := a.saveShot(v.(*session), http.MaxBytesReader(rw, r.Body, 64<<20))
			if err != nil {
				http.Error(rw, err.Error(), http.StatusForbidden)
				return
			}
			json.NewEncoder(rw).Encode(name)
			return
		}
		if rest == "doc" {
			var path string
			done := make(chan struct{})
			a.post(func() { path = v.(*session).doc; close(done) })
			<-done
			serveDoc(rw, r, path)
			return
		}
		r2 := r.Clone(r.Context())
		r2.URL.Path = "/" + rest
		static.ServeHTTP(rw, r2)
	})}
	go srv.Serve(ln)
	return &webServer{ln.Addr().String()}, nil
}
