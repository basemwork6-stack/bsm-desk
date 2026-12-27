package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestListFolder(t *testing.T) {
	dir := t.TempDir()
	os.Mkdir(filepath.Join(dir, "zeta"), 0o700)
	os.WriteFile(filepath.Join(dir, "alpha.txt"), []byte("hello"), 0o600)
	f, err := listFolder(dir)
	if err != nil || len(f.List) != 2 || !f.List[0].Dir || f.List[1].Size != 5 || f.List[1].Name != "alpha.txt" || f.Up != filepath.Dir(dir) {
		t.Fatalf("%+v %v", f, err)
	}
	if f, err = listFolder(f.List[0].Path); err != nil || len(f.List) != 0 {
		t.Errorf("empty folder: %+v %v", f, err)
	}
	if f, err = listFolder(""); err != nil || len(f.List) == 0 {
		t.Errorf("places: %+v %v", f, err)
	}
	for _, p := range []string{"relative", filepath.Join(dir, "missing"), filepath.Join(dir, "alpha.txt")} {
		if _, err := listFolder(p); err == nil {
			t.Error("listed ", p)
		}
	}
}

func TestBrowsePermission(t *testing.T) {
	load := func(perms string) bool {
		dir := t.TempDir()
		os.WriteFile(filepath.Join(dir, "settings.json"), []byte(`{"perms":`+perms+`}`), 0o600)
		return loadSettings(dir).Perms.Browse
	}
	// Settings from before 2.10 have no such switch
	if !load(`{"control":true,"files":true}`) || load(`{"control":false,"files":true}`) || load(`{"control":true,"files":false}`) || load(`{"control":true,"files":true,"browse":false}`) {
		t.Error("wrong start value")
	}
	p := perms{Files: true, Browse: true}
	if !p.within("files").Browse || !p.within("control").Browse || p.within("voice").Browse || p.within("commands").Browse {
		t.Error("wrong kinds of session")
	}
}
