package main

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestConsole(t *testing.T) {
	jobs := make(chan func(), 100)
	all := ""
	var c *console
	dir := t.TempDir()
	os.Mkdir(filepath.Join(dir, "مجلد جديد"), 0o700)
	c = newConsole(dir, func(s string) { all += s; c.took() }, func(f func()) { jobs <- f })
	wait := func(what string, ok func() bool) {
		t.Helper()
		for end := time.After(20 * time.Second); !ok(); {
			select {
			case f := <-jobs:
				f()
			case <-end:
				t.Fatalf("%s: got %q", what, all)
			}
		}
	}
	run := func(text, want string) {
		t.Helper()
		wait("before "+text, func() bool { return c.now == nil })
		all = ""
		c.run(text)
		wait(text, func() bool {
			_, after, _ := strings.Cut(all, text+"\n")
			return strings.Contains(after, want) && strings.HasSuffix(all, c.prompt())
		})
		t.Logf("%q", all)
	}
	run("echo one مرحبا", "one مرحبا")
	run("cd مجلد جديد", "")
	run("echo two>a.txt", "")
	if _, err := os.Stat(filepath.Join(dir, "مجلد جديد", "a.txt")); err != nil {
		t.Fatal(err)
	}
	run("cd ..", "")
	run("cd nowhere", "nowhere")
	if c.dir != dir {
		t.Fatal(c.dir)
	}
	long := "sleep 60"
	if runtime.GOOS == "windows" {
		long = "ping -n 60 127.0.0.1"
	}
	c.run(long)
	time.Sleep(time.Second)
	c.stop()
	at := time.Now()
	wait("stop", func() bool { return c.now == nil })
	if time.Since(at) > 3*time.Second {
		t.Fatal("slow to stop")
	}
	run("echo again", "again")
}

func TestFolderOf(t *testing.T) {
	for text, want := range map[string]string{`cd /d "D:\a b"`: `D:\a b`, "cd..": "..", `CD \`: `\`, "d:": `d:\`} {
		if got, ok := folderOf(text); !ok || got != want {
			t.Errorf("%s: %q %v", text, got, ok)
		}
	}
	for _, text := range []string{"cd a && dir", "cdx", "dir", "cd"} {
		if _, ok := folderOf(text); ok {
			t.Error(text)
		}
	}
}

func TestWholeRunes(t *testing.T) {
	b := []byte("aب")
	if wholeRunes(b) != 3 || wholeRunes(b[:2]) != 1 || wholeRunes([]byte{0xff}) != 1 {
		t.Fatal("cut in the wrong place")
	}
}
