package main

import (
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows/registry"
)

// SETUP is a copy of Microsoft's MicrosoftEdgeWebview2Setup.exe. The registry
// part writes made-up entries, so it only runs where there is no WebView2.
func TestSetupSigned(t *testing.T) {
	setup := os.Getenv("SETUP")
	if setup == "" {
		t.Skip("no SETUP")
	}
	if err := signed(setup); err != nil {
		t.Error("Microsoft's file refused:", err)
	}
	b, _ := os.ReadFile(setup)
	b[len(b)/2] ^= 1
	bad := filepath.Join(t.TempDir(), "bad.exe")
	os.WriteFile(bad, b, 0o600)
	if err := signed(bad); err == nil {
		t.Error("changed file accepted")
	} else {
		t.Log("changed file:", err)
	}
}

func TestFindWeb(t *testing.T) {
	setup := os.Getenv("SETUP")
	if setup == "" || webRegistered(registry.LOCAL_MACHINE)+webRegistered(registry.CURRENT_USER) != "" {
		t.Skip("no SETUP, or a real WebView2")
	}
	b, _ := os.ReadFile(setup) // stands in for the library, which only needs a version
	root := t.TempDir()
	add := func(version string, program bool) string {
		folder := filepath.Join(root, version)
		os.MkdirAll(filepath.Join(folder, `EBWebView\x64`), 0o700)
		os.WriteFile(filepath.Join(folder, `EBWebView\x64\EmbeddedBrowserWebView.dll`), b, 0o600)
		if program {
			os.WriteFile(filepath.Join(folder, webProgram), b, 0o600)
		}
		return folder
	}
	set := func(path, name, value string) {
		k, _, err := registry.CreateKey(registry.CURRENT_USER, webUpdate+path+webClient, registry.ALL_ACCESS|registry.WOW64_32KEY)
		if err != nil {
			t.Fatal(err)
		}
		k.SetStringValue(name, value)
		k.Close()
		t.Cleanup(func() { registry.DeleteKey(registry.CURRENT_USER, webUpdate+path+webClient) })
	}
	pv := func() string {
		k, err := registry.OpenKey(registry.CURRENT_USER, webUpdate+`Clients\`+webClient, registry.QUERY_VALUE|registry.WOW64_32KEY)
		if err != nil {
			return ""
		}
		defer k.Close()
		s, _, _ := k.GetStringValue("pv")
		return s
	}
	if findWeb() {
		t.Error("found one where there is none")
	}
	broken := add("159.0.4402.78", false)
	set(`ClientState\`, "EBWebView", broken)
	set(`Clients\`, "pv", "159.0.4402.78")
	if findWeb() {
		t.Error("an incomplete one counts as found")
	}
	restore := forgetWeb()
	if pv() != "" {
		t.Error("still listed as installed")
	}
	restore()
	if pv() != "159.0.4402.78" {
		t.Error("entry not put back")
	}
	add("99.0.1.1", true)
	older := add("158.0.4300.10", true)
	if !findWeb() || browserPath != older {
		t.Errorf("picked %q", browserPath)
	}
	os.WriteFile(filepath.Join(broken, webProgram), b, 0o600)
	if !findWeb() || browserPath != "" {
		t.Errorf("complete one not used: %q", browserPath)
	}
	forgetWeb()
	if pv() == "" {
		t.Error("a complete one was touched")
	}
}
