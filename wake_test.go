package main

import "testing"

func TestMagicPacket(t *testing.T) {
	p := magicPacket("01:23:45:67:89:ab")
	if len(p) != 102 || p[5] != 0xff || p[6] != 1 || p[101] != 0xab {
		t.Fatalf("%x", p)
	}
	if magicPacket("nonsense") != nil {
		t.Fatal("accepted a bad address")
	}
}
