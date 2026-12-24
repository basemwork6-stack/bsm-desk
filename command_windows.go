package main

import (
	"os/exec"
	"path/filepath"
	"syscall"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const lineEnd = "\r\n"

func expandFolder(s string) string {
	if t, err := registry.ExpandString(s); err == nil {
		return t
	}
	return s
}

// startCommand runs one command in a hidden command prompt. The job lets end
// reach everything the command started.
func startCommand(dir, text string) (*process, func(), error) {
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return nil, nil, err
	}
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, nil, err
	}
	cmd := exec.Command(filepath.Join(system, "cmd.exe"))
	// The code page makes the output UTF-8
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW, CmdLine: `cmd.exe /D /S /C "chcp 65001>nul & ` + text + `"`}
	cmd.Dir = dir
	p, err := begin(cmd)
	if err != nil {
		windows.CloseHandle(job)
		return nil, nil, err
	}
	if h, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(cmd.Process.Pid)); err == nil {
		windows.AssignProcessToJobObject(job, h)
		windows.CloseHandle(h)
	}
	p.release = func() { windows.CloseHandle(job) }
	return p, func() { windows.TerminateJobObject(job, 1); cmd.Process.Kill() }, nil
}
