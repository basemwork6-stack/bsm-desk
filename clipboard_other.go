//go:build !windows && !android

package main

import "github.com/atotto/clipboard"

func clipboardStamp() string         { t, _ := clipboard.ReadAll(); return t }
func clipboardReady() error          { return nil }
func clipboardRead() (string, error) { return clipboard.ReadAll() }
