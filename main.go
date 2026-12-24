// BSM Desk: see and control another computer by its number.
package main

import (
	"flag"
	"os"
	"path/filepath"
)

// selfTest replaces the program in the build made with -tags selftest.
var selfTest func() bool

func main() {
	if selfTest != nil && selfTest() {
		return
	}
	hidden := flag.Bool("hidden", false, "start in the tray")
	data := flag.String("data", "", "settings folder")
	flag.Parse()
	dir := *data
	if dir == "" {
		dir = portableDir()
	}
	if dir == "" {
		base, err := os.UserConfigDir()
		if err != nil {
			fatal(err)
		}
		dir = filepath.Join(base, "BSMDesk")
	}
	runShell(dir, *hidden)
}

// portableDir is a folder named BSM-Desk-data beside the program, if there is one.
// It keeps that copy's settings and number apart from the usual ones.
func portableDir() string {
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	dir := filepath.Join(filepath.Dir(exe), "BSM-Desk-data")
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		return ""
	}
	return dir
}
