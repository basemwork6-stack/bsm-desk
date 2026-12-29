package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
)

type perms struct {
	Control   bool `json:"control"`
	Clipboard bool `json:"clipboard"`
	Files     bool `json:"files"`
	Commands  bool `json:"commands"` // this and the next ones are off unless the owner turns them on
	Sound     bool `json:"sound"`    // hearing what this computer plays
	Record    bool `json:"record"`
	Restart   bool `json:"restart"`
	Lock      bool `json:"lock"` // locking the mouse and keyboard here
	Camera    bool `json:"camera"`
	Browse    bool `json:"browse"` // looking through the folders here and taking files
	Tunnel    bool `json:"tunnel"` // connections to addresses this computer can reach
}

type recent struct {
	ID    string   `json:"id"`
	Name  string   `json:"name"`
	Label string   `json:"label,omitempty"` // the name given to it here
	MACs  []string `json:"macs,omitempty"`  // to wake it on this network
}

type settings struct {
	file          string
	Name          string    `json:"name"`
	PasswordHash  string    `json:"passwordHash"`
	Perms         perms     `json:"perms"`
	Autostart     bool      `json:"autostart"`
	KeepAwake     bool      `json:"keepAwake"`
	Reachable     *bool     `json:"reachable,omitempty"` // the phone app takes requests when it is not in front; nil is yes
	Recents       []recent  `json:"recents"`
	Server        string    `json:"server"`
	View          string    `json:"view"` // how recent sessions are shown
	Key           string    `json:"key"`
	Book          []contact `json:"book,omitempty"`
	History       []*visit  `json:"history,omitempty"`
	License       string    `json:"license,omitempty"`
	OwnerKey      string    `json:"ownerKey,omitempty"` // sealed; only on the developer's computer
	Issued        []issued  `json:"issued,omitempty"`   // licences made here
	TrayHintShown bool      `json:"trayHintShown"`
}

func loadSettings(dir string) *settings {
	s := &settings{file: filepath.Join(dir, "settings.json"), Perms: perms{Control: true, Clipboard: true, Files: true, Browse: true, Camera: true}}
	data, err := os.ReadFile(s.file)
	if err == nil {
		err = json.Unmarshal(data, s)
		var had struct{ Perms map[string]any }
		json.Unmarshal(data, &had)
		if _, ok := had.Perms["browse"]; !ok { // from before 2.10: who may control may also see the files
			s.Perms.Browse = s.Perms.Control && s.Perms.Files
		}
	}
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		// Keep a damaged file: it holds this device's number
		os.WriteFile(s.file+".bad", data, 0o600)
	}
	if s.Recents == nil {
		s.Recents = []recent{}
	}
	return s
}

func (s *settings) save() {
	data, _ := json.MarshalIndent(s, "", "  ")
	os.MkdirAll(filepath.Dir(s.file), 0o700)
	if os.WriteFile(s.file+".tmp", data, 0o600) == nil {
		os.Rename(s.file+".tmp", s.file)
	}
}

// loadKey returns this device's key pair, making one on the first run.
func (s *settings) loadKey() (*keyPair, error) {
	if sealed, err := b64.DecodeString(s.Key); err == nil && len(sealed) > 0 {
		if raw, err := unseal(sealed); err == nil {
			if k, err := newKeyPair(raw); err == nil {
				return k, nil
			}
		}
		// Copied from another computer or user: this one gets its own number
	}
	k, err := newKeyPair(nil)
	if err != nil {
		return nil, err
	}
	sealed, err := seal(k.priv.Bytes())
	if err != nil {
		return nil, err
	}
	s.Key = b64.EncodeToString(sealed)
	s.save()
	return k, nil
}
