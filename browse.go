package main

// The files of this computer, as a visitor sees them who may look through
// them: folders, taking a file, and choosing where a sent one goes.

import (
	"cmp"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

const maxEntries = 5000

type entry struct {
	Name string `json:"n"`
	Path string `json:"p"`
	Dir  bool   `json:"d,omitempty"`
	Size int64  `json:"s"`
	Time int64  `json:"t,omitempty"` // seconds
}

type folder struct {
	Path string  `json:"path"`
	Up   string  `json:"up"` // empty is the list of places
	List []entry `json:"list"`
	Cut  bool    `json:"cut"` // there are more than are listed
}

func canBrowse(p perms) bool { return p.Files && p.Browse }

func listFolder(path string) (*folder, error) {
	if path == "" {
		return &folder{List: drivePlaces()}, nil
	}
	if !filepath.IsAbs(path) {
		return nil, errors.New("path")
	}
	path = filepath.Clean(path)
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	all, err := f.ReadDir(maxEntries + 1)
	f.Close()
	if err != nil && len(all) == 0 && err != io.EOF {
		return nil, err
	}
	out := &folder{Path: path, List: []entry{}}
	if len(all) > maxEntries {
		all, out.Cut = all[:maxEntries], true
	}
	if up := filepath.Dir(path); up != path {
		out.Up = up
	}
	for _, e := range all {
		full := filepath.Join(path, e.Name())
		st, err := e.Info()
		if err == nil && st.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
			st, err = os.Stat(full)
		}
		if err != nil || hiddenFile(e.Name(), st) || !st.IsDir() && !st.Mode().IsRegular() {
			continue
		}
		x := entry{Name: e.Name(), Path: full, Dir: st.IsDir(), Time: st.ModTime().Unix()}
		if !x.Dir {
			x.Size = st.Size()
		}
		out.List = append(out.List, x)
	}
	slices.SortFunc(out.List, func(a, b entry) int {
		if a.Dir != b.Dir {
			if a.Dir {
				return -1
			}
			return 1
		}
		return cmp.Or(cmp.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)), cmp.Compare(a.Name, b.Name))
	})
	return out, nil
}

// giveFile lets this session's page read one file, to send it.
func (s *session) giveFile(path string) (map[string]any, error) {
	if !filepath.IsAbs(path) {
		return nil, errors.New("path")
	}
	st, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if !st.Mode().IsRegular() {
		return nil, errors.New("not a file")
	}
	f, err := os.Open(path) // fails now if it can't be read
	if err != nil {
		return nil, err
	}
	f.Close()
	if s.give == nil {
		s.give = map[string]string{}
	}
	id := randomHex(12)
	s.give[id] = path
	return map[string]any{"id": id, "name": filepath.Base(path), "size": st.Size()}, nil
}

func (a *app) serveGiven(rw http.ResponseWriter, r *http.Request, s *session) {
	path := ""
	done := make(chan struct{})
	a.post(func() {
		if s.kind == "host" && s.allowed(canBrowse) {
			path = s.give[r.URL.Query().Get("id")]
		}
		close(done)
	})
	<-done
	if path == "" {
		http.Error(rw, "not allowed", http.StatusForbidden)
		return
	}
	f, err := os.Open(path)
	if err != nil {
		http.Error(rw, "unreadable", http.StatusNotFound)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		http.Error(rw, "unreadable", http.StatusNotFound)
		return
	}
	rw.Header().Set("Content-Type", "application/octet-stream")
	http.ServeContent(rw, r, "", st.ModTime(), f)
}
