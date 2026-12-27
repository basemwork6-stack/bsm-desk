//go:build !windows

package main

import (
	"os"
	"strings"
)

func drivePlaces() (list []entry) {
	if home, err := os.UserHomeDir(); err == nil {
		list = append(list, entry{Name: "home", Path: home, Dir: true})
	}
	return append(list, entry{Name: "/", Path: "/", Dir: true})
}

func hiddenFile(name string, _ os.FileInfo) bool { return strings.HasPrefix(name, ".") }
