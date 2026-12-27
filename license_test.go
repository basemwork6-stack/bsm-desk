package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"testing"
)

func TestLicense(t *testing.T) {
	pub, key, _ := ed25519.GenerateKey(nil)
	old := licensePub
	defer func() { licensePub = old }()
	licensePub = base64.StdEncoding.EncodeToString(pub)
	for _, n := range []int{0, 1, 5} {
		if got, p := readLicense(" "+makeLicense(key, "012345678", n)+"\n", "012345678"); p != "" || got != n {
			t.Fatal(n, got, p)
		}
	}
	code := makeLicense(key, "012345678", 5)
	if _, p := readLicense(code, "123456789"); p == "" {
		t.Fatal("accepted on another device")
	}
	_, other, _ := ed25519.GenerateKey(nil)
	for _, bad := range []string{"", "BSM1-", "abc", code[:len(code)-2], makeLicense(other, "012345678", 0)} {
		if _, p := readLicense(bad, "012345678"); p == "" {
			t.Fatalf("accepted %q", bad)
		}
	}
	was := licensing
	defer func() { licensing = was }()
	a := &app{set: &settings{License: ""}, id: "012345678", views: map[*session]bool{}}
	if licensing = "off"; a.maxSessions() != 0 {
		t.Fatal("limited while licences are off")
	}
	licensing = "on"
	a = &app{set: &settings{License: code}, id: "012345678", views: map[*session]bool{}}
	if a.maxSessions() != 5 {
		t.Fatal(a.maxSessions())
	}
	a.set.License = "broken"
	if a.maxSessions() != freeSessions {
		t.Fatal(a.maxSessions())
	}
	a.id = "608541153"
	if a.maxSessions() != 0 {
		t.Fatal("own device is limited")
	}
}
