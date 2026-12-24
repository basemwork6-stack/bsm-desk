package main

import "testing"

func TestFindScreen(t *testing.T) {
	list := []screen{{N: 1, ID: 0, W: 1920, H: 1080}, {N: 2, ID: 3, W: 1280, H: 1024, Main: true}, {N: 3, ID: 4, W: 1920, H: 1080}}
	for _, c := range []struct {
		source  string
		w, h, n int
	}{{"screen:3:0", 0, 0, 2}, {"screen:0:0", 0, 0, 1}, {"", 1280, 1024, 2}, {"screen:9:0", 1920, 1080, 2}, {"", 0, 0, 2}} {
		if got := findScreen(list, c.source, c.w, c.h, screen{}).N; got != c.n {
			t.Errorf("%q %dx%d: %d", c.source, c.w, c.h, got)
		}
	}
	if findScreen(list, "", 1280, 1024, list[0]).N != 1 {
		t.Error("ignored what was asked for")
	}
	if findScreen(nil, "screen:0:0", 1, 1, screen{}) != (screen{}) {
		t.Error("made up a screen")
	}
}
