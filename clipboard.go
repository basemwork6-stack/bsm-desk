package main

import "github.com/atotto/clipboard"

func clipboardRead() (string, error) { return clipboard.ReadAll() }
func clipboardWrite(s string) error  { return clipboard.WriteAll(s) }
