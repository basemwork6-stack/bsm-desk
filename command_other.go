//go:build !windows

package main

import (
	"os/exec"
	"syscall"
)

const lineEnd = "\n"

func expandFolder(s string) string { return s }

func startCommand(dir, text string) (*process, func(), error) {
	cmd := exec.Command("sh", "-c", text)
	cmd.Dir = dir
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	p, err := begin(cmd)
	if err != nil {
		return nil, nil, err
	}
	return p, func() { syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }, nil
}
