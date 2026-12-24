package main

import (
	"encoding/base64"
	"encoding/binary"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const (
	uninstallKey = `Software\Microsoft\Windows\CurrentVersion\Uninstall\BSMDesk`
	printerName  = "BSM Desk"
)

func elevated() bool { return windows.GetCurrentProcessToken().IsElevated() }

// ---------- one running copy, always the newest ----------

func fileVersion(path string) (v uint64) {
	size, err := windows.GetFileVersionInfoSize(path, nil)
	if err != nil {
		return 0
	}
	buf := make([]byte, size)
	if windows.GetFileVersionInfo(path, 0, size, unsafe.Pointer(&buf[0])) != nil {
		return 0
	}
	var info *windows.VS_FIXEDFILEINFO
	n := uint32(unsafe.Sizeof(*info))
	if windows.VerQueryValue(unsafe.Pointer(&buf[0]), `\`, unsafe.Pointer(&info), &n) != nil {
		return 0
	}
	return uint64(info.FileVersionMS)<<32 | uint64(info.FileVersionLS)
}

// replaceRunning deals with the copy that is already running. It reports false
// when that copy stays, which is then brought to the front.
func replaceRunning(trayTitle string, always bool) bool {
	var h uintptr
	for range 30 {
		if h, _, _ = pFindWindow.Call(uintptr(unsafe.Pointer(u16(classTray))), uintptr(unsafe.Pointer(u16(trayTitle)))); h != 0 {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if h == 0 {
		return true // it was just closing
	}
	var pid uint32
	windows.GetWindowThreadProcessId(windows.HWND(h), &pid)
	p, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.SYNCHRONIZE, false, pid)
	if err == nil {
		defer windows.CloseHandle(p)
		buf := make([]uint16, 1024)
		n := uint32(len(buf))
		self, _ := os.Executable()
		if windows.QueryFullProcessImageName(p, 0, &buf[0], &n) == nil && fileVersion(self) > fileVersion(windows.UTF16ToString(buf[:n])) {
			always = true
		}
	}
	if !always {
		pPostMessage.Call(h, wmShowMain, 0, 0)
		return false
	}
	pPostMessage.Call(h, wmClose, 0, 0) // every version ends properly on this
	for range 60 {
		if r, _, _ := user32.NewProc("IsWindow").Call(h); r == 0 {
			if err == nil {
				if r, _ := windows.WaitForSingleObject(p, 5000); r != windows.WAIT_OBJECT_0 {
					// Copies before 2.3 could get stuck and never end by themselves
					if old, err := windows.OpenProcess(windows.PROCESS_TERMINATE, false, pid); err == nil {
						log.Print("ending a stuck copy: ", windows.TerminateProcess(old, 1))
						windows.CloseHandle(old)
						windows.WaitForSingleObject(p, 3000)
					}
				}
			}
			return true
		}
		time.Sleep(100 * time.Millisecond)
	}
	pMessageBox.Call(0, uintptr(unsafe.Pointer(u16("ما زالت نسخة أخرى من BSM Desk تعمل ولم تُغلق.\n\nانقر بالزر الأيمن على أيقونتها بجانب الساعة، واختر «إنهاء»، ثم افتح هذه النسخة من جديد."))), uintptr(unsafe.Pointer(u16("BSM Desk"))), 0x30)
	return false
}

// ---------- installing ----------

func installedExe() string {
	dir, err := windows.KnownFolderPath(windows.FOLDERID_LocalAppData, 0)
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "Programs", "BSM Desk", "BSM-Desk.exe")
}

func isInstalled() bool {
	self, _ := os.Executable()
	return strings.EqualFold(self, installedExe())
}

func shortcutPaths() (list []string) {
	for _, f := range []*windows.KNOWNFOLDERID{windows.FOLDERID_Desktop, windows.FOLDERID_Programs} {
		if dir, err := windows.KnownFolderPath(f, 0); err == nil {
			list = append(list, filepath.Join(dir, "BSM Desk.lnk"))
		}
	}
	return
}

// installSelf copies the program into the user's own programs folder, which
// needs no administrator, and starts it from there.
func installSelf() error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	dst := installedExe()
	if dst == "" {
		return errors.New("no programs folder")
	}
	if !strings.EqualFold(self, dst) {
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			return err
		}
		if err := copyFile(self, dst+".new"); err != nil {
			return err
		}
		os.Remove(dst + ".old")
		os.Rename(dst, dst+".old") // a running program can be renamed, not replaced
		if err := os.Rename(dst+".new", dst); err != nil {
			os.Rename(dst+".old", dst)
			return err
		}
	}
	var failed error
	for _, lnk := range shortcutPaths() {
		if err := makeShortcut(dst, lnk); err != nil {
			log.Print("shortcut: ", lnk, ": ", err)
			failed = err
		}
	}
	k, _, err := registry.CreateKey(registry.CURRENT_USER, uninstallKey, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	for name, v := range map[string]string{"DisplayName": "BSM Desk", "DisplayVersion": version, "Publisher": "باسم الحمادي", "Contact": supportMail, "HelpLink": "mailto:" + supportMail, "DisplayIcon": dst, "InstallLocation": filepath.Dir(dst), "UninstallString": `"` + dst + `" -uninstall`} {
		if err := k.SetStringValue(name, v); err != nil {
			return err
		}
	}
	k.SetDWordValue("NoModify", 1)
	k.SetDWordValue("NoRepair", 1)
	if err := autostartFor(dst, true); err != nil {
		return err
	}
	return failed
}

func startInstalled() error { return exec.Command(installedExe(), "-replace").Start() }

func copyFile(from, to string) error {
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(to)
	if err != nil {
		return err
	}
	if _, err = io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

func uninstall(trayTitle string) {
	text := "هل تريد إزالة BSM Desk من هذا الجهاز؟\n\nتبقى الملفات المستلمة وإعداداتك ورقم الجهاز كما هي."
	if r, _, _ := pMessageBox.Call(0, uintptr(unsafe.Pointer(u16(text))), uintptr(unsafe.Pointer(u16("BSM Desk"))), 0x24); r != 6 {
		return
	}
	if h, _, _ := pFindWindow.Call(uintptr(unsafe.Pointer(u16(classTray))), uintptr(unsafe.Pointer(u16(trayTitle)))); h != 0 && !replaceRunning(trayTitle, true) {
		return
	}
	removeInstall()
	dst := installedExe()
	// The program can't delete itself while it runs. Only its own files go.
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return
	}
	cmd := exec.Command(filepath.Join(system, "cmd.exe"))
	cmd.Dir = system
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW,
		CmdLine: fmt.Sprintf(`cmd.exe /D /S /C "ping -n 3 127.0.0.1>nul & del /q "%s" "%s.old" & rmdir "%s""`, dst, dst, filepath.Dir(dst))}
	cmd.Start()
}

func removeInstall() {
	for _, lnk := range shortcutPaths() {
		os.Remove(lnk)
	}
	autostartFor("", false)
	registry.DeleteKey(registry.CURRENT_USER, uninstallKey)
}

// makeShortcut writes a .lnk file through the shell's own IShellLink object.
func makeShortcut(exe, lnk string) error {
	hr := func(r uintptr) error {
		if int32(r) < 0 {
			return syscall.Errno(uint32(r))
		}
		return nil
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED) // may already be done
	clsid, _ := windows.GUIDFromString("{00021401-0000-0000-C000-000000000046}")
	iidLink, _ := windows.GUIDFromString("{000214F9-0000-0000-C000-000000000046}")
	iidFile, _ := windows.GUIDFromString("{0000010B-0000-0000-C000-000000000046}")
	type object struct{ methods *[32]uintptr }
	call := func(o *object, method int, a ...uintptr) error {
		r, _, _ := syscall.SyscallN(o.methods[method], append([]uintptr{uintptr(unsafe.Pointer(o))}, a...)...)
		return hr(r)
	}
	text := func(s string) uintptr { return uintptr(unsafe.Pointer(u16(s))) }
	var link, file *object
	r, _, _ := windows.NewLazySystemDLL("ole32.dll").NewProc("CoCreateInstance").Call(uintptr(unsafe.Pointer(&clsid)), 0, 1, uintptr(unsafe.Pointer(&iidLink)), uintptr(unsafe.Pointer(&link)))
	if err := hr(r); err != nil {
		return err
	}
	defer call(link, 2)
	if err := errors.Join(call(link, 20, text(exe)), call(link, 9, text(filepath.Dir(exe))), call(link, 17, text(exe), 0)); err != nil {
		return err
	}
	if err := call(link, 0, uintptr(unsafe.Pointer(&iidFile)), uintptr(unsafe.Pointer(&file))); err != nil {
		return err
	}
	defer call(file, 2)
	return call(file, 6, text(lnk), 1)
}

// startElevated starts this program as administrator in place of this copy.
func startElevated(resume string) error {
	args := "-replace -hidden -resume " + resume
	if f := flag.Lookup("data"); f != nil && f.Value.String() != "" {
		args += ` -data "` + strings.TrimRight(f.Value.String(), `\`) + `"`
	}
	return runElevated(args)
}

// runElevated starts this program again after Windows asks the user to agree.
func runElevated(args string) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	return windows.ShellExecute(0, u16("runas"), u16(self), u16(args), nil, 1)
}

// ---------- the "BSM Desk" printer ----------

func hasPrinter() bool {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, `SYSTEM\CurrentControlSet\Control\Print\Printers\`+printerName, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	k.Close()
	return true
}

// The printer is Windows' own PDF printer writing into one file, which the
// program then sends to the other computer. Nothing foreign is installed.
func addPrinter(file string) error {
	q := func(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }
	script := `$ErrorActionPreference='Stop'
$port=` + q(file) + `; $name=` + q(printerName) + `; $driver='Microsoft Print To PDF'
if (-not (Get-PrinterDriver -Name $driver -ErrorAction SilentlyContinue)) { Add-PrinterDriver -Name $driver }
if (-not (Get-PrinterPort -Name $port -ErrorAction SilentlyContinue)) { Add-PrinterPort -Name $port }
if (Get-Printer -Name $name -ErrorAction SilentlyContinue) { Set-Printer -Name $name -DriverName $driver -PortName $port } else { Add-Printer -Name $name -DriverName $driver -PortName $port }`
	raw := []byte{}
	for _, c := range utf16.Encode([]rune(script)) {
		raw = binary.LittleEndian.AppendUint16(raw, c)
	}
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return err
	}
	cmd := exec.Command(filepath.Join(system, `WindowsPowerShell\v1.0\powershell.exe`), "-NoProfile", "-NonInteractive", "-EncodedCommand", base64.StdEncoding.EncodeToString(raw))
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("%w: %s", err, clip(string(out), 600))
	}
	return nil
}

func printerSetup(file string) {
	text, kind := "أُضيفت طابعة «BSM Desk».\n\nأثناء الاتصال، اختر هذه الطابعة في أي برنامج لتنتقل الورقة إلى الجهاز الآخر وتُطبع هناك.", uintptr(0x40)
	if err := addPrinter(file); err != nil {
		text, kind = "تعذّرت إضافة الطابعة.\n\n"+err.Error(), 0x10
	}
	os.WriteFile(filepath.Join(filepath.Dir(file), "setup.txt"), []byte(time.Now().Format(time.DateTime)+" "+text), 0o600)
	pMessageBox.Call(0, uintptr(unsafe.Pointer(u16(text))), uintptr(unsafe.Pointer(u16("BSM Desk"))), kind)
}
