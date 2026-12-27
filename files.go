package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
)

var (
	reReserved = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com\d|lpt\d)(\.|$)`)
	reBadChars = regexp.MustCompile("[<>:\"/\\\\|?*\x00-\x1f\u200e\u200f\u202a-\u202e\u2066-\u2069]")
)

func safeName(name string) string {
	if i := strings.LastIndexAny(name, `/\`); i >= 0 {
		name = name[i+1:]
	}
	n := strings.TrimRight(reBadChars.ReplaceAllString(name, "_"), ". ")
	if r := []rune(n); len(r) > 180 {
		n = string(r[len(r)-180:])
	}
	if n == "" || reReserved.MatchString(n) {
		n = "file_" + n
	}
	return n
}

type inFile struct {
	f         *os.File
	target    string
	size, got int64
}

// receiver saves one side's files into a folder. Nothing is ever opened or run.
type receiver struct {
	mu   sync.Mutex
	dir  string
	open map[string]*inFile
	last [2]string // id and path of the last complete file
}

// begin starts a file in the folder "to", or in the usual one if that is empty.
func (r *receiver) begin(id, name string, size int64, to string) (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if size < 0 || len(r.open) >= 8 || r.open[id] != nil {
		return "", errors.New("bad file")
	}
	if to == "" {
		to = r.dir
		if err := os.MkdirAll(to, 0o755); err != nil {
			return "", err
		}
	}
	name = safeName(name)
	ext := filepath.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	for i := 0; i < 1000; i++ {
		target := filepath.Join(to, name)
		if i > 0 {
			target = filepath.Join(to, fmt.Sprintf("%s (%d)%s", stem, i, ext))
		}
		// Reserve the final name, so two transfers can't collide
		h, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
		if errors.Is(err, os.ErrExist) {
			continue
		}
		if err != nil {
			return "", err
		}
		h.Close()
		f, err := os.Create(target + ".part")
		if err != nil {
			os.Remove(target)
			return "", err
		}
		r.open[id] = &inFile{f: f, target: target, size: size}
		return filepath.Base(target), nil
	}
	return "", errors.New("too many files with this name")
}

func (r *receiver) write(id string, src io.Reader) (int64, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	f := r.open[id]
	if f == nil {
		return 0, errors.New("no such file")
	}
	n, err := io.Copy(f.f, io.LimitReader(src, f.size-f.got+1))
	f.got += n
	if err == nil && f.got > f.size {
		err = errors.New("too long")
	}
	if err != nil {
		r.drop(id)
		return 0, err
	}
	return f.got, nil
}

func (r *receiver) end(id string) (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	f := r.open[id]
	if f == nil || f.got != f.size {
		r.drop(id)
		return "", errors.New("incomplete")
	}
	delete(r.open, id)
	if err := f.f.Close(); err != nil {
		return "", err
	}
	r.last = [2]string{id, f.target}
	return filepath.Base(f.target), os.Rename(f.target+".part", f.target)
}

func (r *receiver) finished(id string) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.last[0] != id {
		return ""
	}
	return r.last[1]
}

func (r *receiver) drop(id string) {
	if f := r.open[id]; f != nil {
		delete(r.open, id)
		f.f.Close()
		os.Remove(f.target + ".part")
		os.Remove(f.target)
	}
}

func (r *receiver) abort(id string) { r.mu.Lock(); r.drop(id); r.mu.Unlock() }

func (r *receiver) abortAll() {
	r.mu.Lock()
	for id := range r.open {
		r.drop(id)
	}
	r.mu.Unlock()
}
