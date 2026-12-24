package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"
)

// beginRecord opens the file that a session is recorded into, at this computer.
func (a *app) beginRecord(s *session) (string, error) {
	if s.rec != nil || !s.accepted {
		return "", errNotAllowed
	}
	f, name, err := a.newFile("تسجيل", s, ".webm")
	s.rec = f
	return name, err
}

// newFile makes a file for something kept of a session, named after it.
func (a *app) newFile(what string, s *session, ext string) (*os.File, string, error) {
	if err := os.MkdirAll(a.filesDir(), 0o755); err != nil {
		return nil, "", err
	}
	stem := safeName(what + " " + a.nameOf(s.peerID) + " " + time.Now().Format("2006-01-02 15-04-05"))
	for i := range 100 {
		name := stem + ext
		if i > 0 {
			name = fmt.Sprintf("%s (%d)%s", stem, i, ext)
		}
		f, err := os.OpenFile(filepath.Join(a.filesDir(), name), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
		if errors.Is(err, os.ErrExist) {
			continue
		}
		return f, name, err
	}
	return nil, "", errors.New("too many files")
}

// saveShot keeps a picture of the other computer's screen, at this computer.
func (a *app) saveShot(s *session, png io.Reader) (name string, err error) {
	var f *os.File
	err = errNotAllowed
	done := make(chan struct{})
	a.post(func() {
		if s.kind == "view" && s.accepted {
			f, name, err = a.newFile("لقطة", s, ".png")
		}
		close(done)
	})
	<-done
	if err != nil {
		return "", err
	}
	_, err = io.Copy(f, png)
	return name, errors.Join(err, f.Close())
}

// endRecord keeps what was written so far, however the session ended.
func (s *session) endRecord() {
	if s.rec != nil {
		s.rec.Close()
		s.rec = nil
	}
}

func appendRecord(f *os.File, src io.Reader) error {
	if f == nil {
		return errNotAllowed
	}
	_, err := io.Copy(f, src)
	return err
}
