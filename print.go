package main

import (
	"bytes"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Only these are opened for printing: the browser shows them without running anything.
var printTypes = map[string]string{
	".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".txt": "text/plain; charset=utf-8",
}

func printJob(dir string) string { return filepath.Join(dir, "print", "job.pdf") }

// openPrint shows a received file in its own window with the print dialog. The
// paper comes out only after someone presses print there.
func (a *app) openPrint(path string) error {
	if phone || printTypes[strings.ToLower(filepath.Ext(path))] == "" {
		return errors.New("type")
	}
	if a.printing >= 3 {
		return errors.New("too many")
	}
	a.printing++
	s := &session{kind: "print", doc: path}
	a.open(s, windowOptions{File: "print.html", Title: "طباعة – BSM Desk", Width: 860, Height: 680, OnClosed: func() { a.printing-- }})
	return nil
}

// serveDoc gives a window the one document that belongs to it.
func serveDoc(rw http.ResponseWriter, r *http.Request, path string) {
	f, err := os.Open(path)
	if path == "" || err != nil {
		http.NotFound(rw, r)
		return
	}
	defer f.Close()
	rw.Header().Set("Content-Type", printTypes[strings.ToLower(filepath.Ext(path))])
	http.ServeContent(rw, r, "", time.Time{}, f)
}

// installPrinter adds the "BSM Desk" printer and shows on the first screen how it went.
func (a *app) installPrinter() {
	if a.adding {
		return
	}
	a.adding = true
	a.tellPrinter("")
	go func() {
		problem := askPrinter(printJob(filepath.Dir(a.set.file)))
		a.post(func() {
			a.adding = false
			a.refresh()
			a.tellPrinter(problem)
		})
	}()
}

func (a *app) tellPrinter(problem string) {
	if a.main != nil {
		a.main.push("printer", map[string]any{"busy": a.adding, "problem": problem})
	}
}

// watchPrinter sends what is printed on the "BSM Desk" printer to the connected computer.
func (a *app) watchPrinter() {
	job := printJob(filepath.Dir(a.set.file))
	os.MkdirAll(filepath.Dir(job), 0o700)
	last := int64(-1)
	for range time.Tick(600 * time.Millisecond) {
		size := finishedPDF(job)
		if size <= 0 || size != last {
			last = size
			continue
		}
		last = -1
		ready := filepath.Join(filepath.Dir(job), "print-"+randomHex(8)+".pdf")
		if err := os.Rename(job, ready); err != nil {
			continue // Windows is still writing it
		}
		a.post(func() { a.sendPrint(ready) })
	}
}

func finishedPDF(path string) int64 {
	f, err := os.Open(path)
	if err != nil {
		return -1
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return -1
	}
	tail := make([]byte, min(1024, st.Size()))
	if _, err := f.ReadAt(tail, st.Size()-int64(len(tail))); err != nil && err != io.EOF {
		return -1
	}
	if !bytes.Contains(tail, []byte("%%EOF")) {
		return -1
	}
	return st.Size()
}

func (a *app) sendPrint(path string) {
	var to *session
	for _, s := range a.guests {
		// Of several guests, the one who clicked or typed here last
		if s.allowed(canFiles) && (to == nil || s.focused.After(to.focused)) {
			to = s
		}
	}
	for s := range a.views {
		// With several devices open, the one last looked at
		if s.accepted && s.win != nil && (to == nil || to.kind == "view" && s.focused.After(to.focused)) {
			to = s
		}
	}
	if to == nil {
		// Nobody is connected: keep the document where received files go
		os.MkdirAll(a.filesDir(), 0o755)
		if err := os.Rename(path, filepath.Join(a.filesDir(), "طباعة "+time.Now().Format("2006-01-02 15-04-05")+".pdf")); err != nil {
			log.Print("print: ", err)
		}
		return
	}
	if to.doc != "" {
		os.Remove(to.doc)
	}
	to.doc = path
	to.push("print", nil)
}
