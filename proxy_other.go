//go:build !windows

package main

import "net/url"

func systemProxy(string) *url.URL { return nil }
