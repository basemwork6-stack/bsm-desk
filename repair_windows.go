package main

// Microsoft's WebView2, which shows every window of this program, can be
// missing or incomplete: Windows then lists it as installed, but its program
// file is gone and nothing opens (error 80070002). This finds a complete copy,
// or has Microsoft's own installer put it back.

import (
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unsafe"

	"github.com/wailsapp/go-webview2/webviewloader"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const (
	webSetup   = "https://go.microsoft.com/fwlink/p/?LinkId=2124703" // Microsoft's small online installer
	webUpdate  = `Software\Microsoft\EdgeUpdate\`
	webClient  = `{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}`
	webProgram = "msedgewebview2.exe"
	webWaiting = "BSM Desk: تثبيت WebView2"
)

// browserPath is the WebView2 folder to use; empty means the one Windows names.
var browserPath string

func ask(text string, kind uintptr) bool {
	r, _, _ := pMessageBox.Call(0, uintptr(unsafe.Pointer(u16(text))), uintptr(unsafe.Pointer(u16("BSM Desk"))), kind|0x180000) // right to left
	return r == 6
}

// webRegistered is the folder of the installed WebView2 according to Windows.
func webRegistered(hive registry.Key) string {
	k, err := registry.OpenKey(hive, webUpdate+`ClientState\`+webClient, registry.QUERY_VALUE|registry.WOW64_32KEY)
	if err != nil {
		return ""
	}
	defer k.Close()
	s, _, _ := k.GetStringValue("EBWebView")
	return s
}

func webComplete(folder string) bool {
	if _, err := os.Stat(filepath.Join(folder, webProgram)); err != nil {
		return false
	}
	v, err := webviewloader.GetAvailableCoreWebView2BrowserVersionString(folder)
	return err == nil && v != ""
}

// findWeb looks for a WebView2 that can start.
func findWeb() bool {
	browserPath = ""
	named := webRegistered(registry.LOCAL_MACHINE)
	if named == "" {
		named = webRegistered(registry.CURRENT_USER)
	}
	v, _ := webviewloader.GetAvailableCoreWebView2BrowserVersionString("")
	if v != "" && (named == "" || webComplete(named)) {
		log.Print("webview2 ", v)
		return true
	}
	log.Printf("webview2 is not complete: version %q, folder %q", v, named)
	roots := []string{filepath.Join(os.Getenv("ProgramFiles(x86)"), `Microsoft\EdgeWebView\Application`), filepath.Join(os.Getenv("LocalAppData"), `Microsoft\EdgeWebView\Application`)}
	if named != "" {
		roots = append(roots, filepath.Dir(named))
	}
	best := ""
	for _, root := range roots {
		all, _ := os.ReadDir(root)
		for _, e := range all {
			folder := filepath.Join(root, e.Name())
			if !e.IsDir() || !webComplete(folder) {
				continue
			}
			if best == "" {
				best = folder
			} else if c, err := webviewloader.CompareBrowserVersions(e.Name(), filepath.Base(best)); err == nil && c > 0 {
				best = folder
			}
		}
	}
	if best == "" {
		return false
	}
	log.Print("webview2 from ", best)
	browserPath = best
	return true
}

func needWebView() {
	if !findWeb() && !offerWeb("") {
		os.Exit(1)
	}
}

// offerWeb asks before anything is installed, and reports whether WebView2 is there now.
func offerWeb(detail string) bool {
	if detail != "" {
		detail = "\n\n(" + detail + ")"
	}
	if !ask("مكوّن WebView2 المجاني من مايكروسوفت غير موجود على هذا الجهاز أو ناقص، والبرنامج يحتاجه لعرض نوافذه.\n\nهل تريد أن ينزّله البرنامج من مايكروسوفت ويثبّته الآن؟ يستغرق ذلك بضع دقائق ويحتاج إلى الإنترنت. إذا سألك ويندوز عن الإذن فاضغط «نعم»."+detail, 0x24) {
		return false
	}
	done := make(chan struct{})
	go func() {
		pMessageBox.Call(0, uintptr(unsafe.Pointer(u16("يجري تنزيل WebView2 وتثبيته. انتظر بضع دقائق، وسيُفتح البرنامج وحده بعد ذلك."))), uintptr(unsafe.Pointer(u16(webWaiting))), 0x180040)
		close(done)
	}()
	err := installWeb()
	for range 20 { // the notice may not be up yet
		select {
		case <-done:
		default:
			if h, _, _ := user32.NewProc("FindWindowW").Call(0, uintptr(unsafe.Pointer(u16(webWaiting)))); h != 0 {
				user32.NewProc("PostMessageW").Call(h, 0x10, 0, 0) // WM_CLOSE
			}
			time.Sleep(50 * time.Millisecond)
			continue
		}
		break
	}
	log.Print("webview2 installed: ", err)
	if err == nil && findWeb() {
		return true
	}
	if ask(fmt.Sprintf("لم يكتمل تثبيت WebView2.\n\nيمكنك إصلاحه من ويندوز: الإعدادات، ثم التطبيقات، ثم Microsoft Edge WebView2 Runtime، ثم «تعديل»، ثم «إصلاح».\n\nهل تريد فتح صفحة تنزيله من مايكروسوفت بدلًا من ذلك؟\n\n(%v)", err), 0x34) {
		windows.ShellExecute(0, u16("open"), u16("https://developer.microsoft.com/microsoft-edge/webview2/"), nil, nil, 1)
	}
	return false
}

// installWeb runs setupWeb in a copy of this program, with administrator
// rights if WebView2 belongs to the whole computer.
func installWeb() error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	if webRegistered(registry.LOCAL_MACHINE) == "" || elevated() {
		return setupResult(exec.Command(self, "-setup-webview").Run())
	}
	type info struct { // SHELLEXECUTEINFOW
		size, mask            uint32
		hwnd                  uintptr
		verb, file, args, dir *uint16
		show                  int32
		inst, list            uintptr
		class                 *uint16
		key                   uintptr
		hot                   uint32
		icon, process         uintptr
	}
	x := info{mask: 0x40, verb: u16("runas"), file: u16(self), args: u16("-setup-webview")}
	x.size = uint32(unsafe.Sizeof(x))
	if r, _, err := windows.NewLazySystemDLL("shell32.dll").NewProc("ShellExecuteExW").Call(uintptr(unsafe.Pointer(&x))); r == 0 {
		return err
	}
	h := windows.Handle(x.process)
	defer windows.CloseHandle(h)
	windows.WaitForSingleObject(h, windows.INFINITE)
	var code uint32
	if err := windows.GetExitCodeProcess(h, &code); err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("setup ended with %#x", code)
	}
	return nil
}

func setupResult(err error) error {
	if e := (*exec.ExitError)(nil); errors.As(err, &e) {
		return fmt.Errorf("setup ended with %#x", uint32(e.ExitCode()))
	}
	return err
}

// setupWeb is the whole work of the copy started by installWeb; it returns its exit code.
func setupWeb() int {
	dir, err := os.MkdirTemp("", "bsmdesk")
	if err != nil {
		return 2
	}
	defer os.RemoveAll(dir)
	file := filepath.Join(dir, "MicrosoftEdgeWebview2Setup.exe")
	if err := download(webSetup, file); err != nil {
		return 3
	}
	// Nobody can change the file between the check and the start
	h, err := windows.CreateFile(u16(file), windows.GENERIC_READ, windows.FILE_SHARE_READ, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		return 4
	}
	defer windows.CloseHandle(h)
	if err := signed(file); err != nil {
		return 5
	}
	restore := forgetWeb()
	err = exec.Command(file, "/silent", "/install").Run()
	if err != nil {
		restore()
	}
	if e := (*exec.ExitError)(nil); errors.As(err, &e) {
		return e.ExitCode()
	} else if err != nil {
		return 6
	}
	return 0
}

// forgetWeb makes Microsoft's installer see that an incomplete WebView2 is not
// installed; it does nothing otherwise. The result puts the entry back.
func forgetWeb() (restore func()) {
	var back []func()
	for _, hive := range []registry.Key{registry.LOCAL_MACHINE, registry.CURRENT_USER} {
		if folder := webRegistered(hive); folder == "" || webComplete(folder) {
			continue
		}
		k, err := registry.OpenKey(hive, webUpdate+`Clients\`+webClient, registry.QUERY_VALUE|registry.SET_VALUE|registry.WOW64_32KEY)
		if err != nil {
			continue
		}
		if v, _, err := k.GetStringValue("pv"); err == nil && k.DeleteValue("pv") == nil {
			back = append(back, func() { k.SetStringValue("pv", v) })
		}
	}
	return func() {
		for _, f := range slices.Backward(back) {
			f()
		}
	}
}

func download(url, file string) error {
	c := http.Client{Timeout: 5 * time.Minute}
	r, err := c.Get(url)
	if err != nil {
		return err
	}
	defer r.Body.Close()
	if r.StatusCode != http.StatusOK || !strings.EqualFold(r.Request.URL.Scheme, "https") {
		return errors.New(r.Status)
	}
	f, err := os.Create(file)
	if err != nil {
		return err
	}
	_, err = io.Copy(f, io.LimitReader(r.Body, 50<<20))
	return errors.Join(err, f.Close())
}

// signed checks the file's publisher signature the way Windows does.
func signed(file string) error {
	f := windows.WinTrustFileInfo{FilePath: u16(file)}
	f.Size = uint32(unsafe.Sizeof(f))
	d := windows.WinTrustData{UIChoice: windows.WTD_UI_NONE, RevocationChecks: windows.WTD_REVOKE_NONE, UnionChoice: windows.WTD_CHOICE_FILE, StateAction: windows.WTD_STATEACTION_VERIFY, FileOrCatalogOrBlobOrSgnrOrCert: unsafe.Pointer(&f)}
	d.Size = uint32(unsafe.Sizeof(d))
	err := windows.WinVerifyTrustEx(windows.InvalidHWND, &windows.WINTRUST_ACTION_GENERIC_VERIFY_V2, &d)
	d.StateAction = windows.WTD_STATEACTION_CLOSE
	windows.WinVerifyTrustEx(windows.InvalidHWND, &windows.WINTRUST_ACTION_GENERIC_VERIFY_V2, &d)
	return err
}
