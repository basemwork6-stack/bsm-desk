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
	if err := os.MkdirAll(a.filesDir(), 0o755); err != nil {
		return "", err
	}
	stem := safeName("تسجيل " + a.nameOf(s.peerID) + " " + time.Now().Format("2006-01-02 15-04-05"))
	for i := range 100 {
		name := stem + ".webm"
		if i > 0 {
			name = fmt.Sprintf("%s (%d).webm", stem, i)
		}
		f, err := os.OpenFile(filepath.Join(a.filesDir(), name), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
		if errors.Is(err, os.ErrExist) {
			continue
		}
		if err == nil {
			s.rec = f
		}
		return name, err
	}
	return "", errors.New("too many recordings")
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
