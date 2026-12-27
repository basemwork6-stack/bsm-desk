package main

import (
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

// The "BSM Desk" printer is Windows' own PDF printer writing into one file,
// which the program then sends to the other computer. Nothing foreign is installed.
const (
	printerName   = "BSM Desk"
	printerDriver = "Microsoft Print To PDF"
)

var (
	winspool       = windows.NewLazySystemDLL("winspool.drv")
	pOpenPrinter   = winspool.NewProc("OpenPrinterW")
	pClosePrinter  = winspool.NewProc("ClosePrinter")
	pXcvData       = winspool.NewProc("XcvDataW")
	pAddPrinter    = winspool.NewProc("AddPrinterW")
	pDeletePrinter = winspool.NewProc("DeletePrinter")
)

func hasPrinter() bool {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, `SYSTEM\CurrentControlSet\Control\Print\Printers\`+printerName, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	k.Close()
	return true
}

func openPrinter(name string, access uint32) (uintptr, error) {
	var h uintptr
	want := struct { // PRINTER_DEFAULTS
		datatype, devmode uintptr
		access            uint32
	}{access: access}
	if r, _, err := pOpenPrinter.Call(uintptr(unsafe.Pointer(u16(name))), uintptr(unsafe.Pointer(&h)), uintptr(unsafe.Pointer(&want))); r == 0 {
		return 0, err
	}
	return h, nil
}

// addPort makes a local port that writes into a file.
func addPort(file string) error {
	h, err := openPrinter(",XcvMonitor Local Port", 1) // SERVER_ACCESS_ADMINISTER
	if err != nil {
		return err
	}
	defer pClosePrinter.Call(h)
	name := windows.StringToUTF16(file)
	var needed, status uint32
	r, _, err := pXcvData.Call(h, uintptr(unsafe.Pointer(u16("AddPort"))), uintptr(unsafe.Pointer(&name[0])), uintptr(len(name)*2), 0, 0, uintptr(unsafe.Pointer(&needed)), uintptr(unsafe.Pointer(&status)))
	if r == 0 {
		return err
	}
	if status != 0 && syscall.Errno(status) != windows.ERROR_ALREADY_EXISTS {
		return syscall.Errno(status)
	}
	return nil
}

// addPrinter asks the print system directly. An older BSM Desk printer is replaced.
func addPrinter(file, driver string) error {
	if err := addPort(file); err != nil {
		return fmt.Errorf("port: %w", err)
	}
	if h, err := openPrinter(printerName, 0xF000C); err == nil { // PRINTER_ALL_ACCESS
		pDeletePrinter.Call(h)
		pClosePrinter.Call(h)
	}
	info := struct { // PRINTER_INFO_2W
		server, name, share, port, driver, comment, location *uint16
		devmode                                              uintptr
		separator, processor, datatype, params               *uint16
		security                                             uintptr
		attributes, priority, defaultPriority                uint32
		start, until, status, jobs, ppm                      uint32
	}{name: u16(printerName), port: u16(file), driver: u16(driver), processor: u16("winprint"), datatype: u16("RAW"), attributes: 0x40}
	h, _, err := pAddPrinter.Call(0, 2, uintptr(unsafe.Pointer(&info)))
	if h == 0 {
		return fmt.Errorf("printer: %w", err)
	}
	pClosePrinter.Call(h)
	return nil
}

// preparePrinting starts the print service and brings back Windows' PDF driver
// where it was taken out. The answer begins with "service" or "driver" if that failed.
const preparePrinting = `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$step='service'
try {
  if ((Get-Service Spooler).Status -ne 'Running') { Start-Service Spooler }
  $step='driver'
  $driver='` + printerDriver + `'
  if (-not (Get-PrinterDriver -Name $driver -ErrorAction SilentlyContinue)) {
    try { Add-PrinterDriver -Name $driver } catch {
      Enable-WindowsOptionalFeature -Online -FeatureName 'Printing-PrintToPDFServices-Features' -All -NoRestart | Out-Null
      if (-not (Get-PrinterDriver -Name $driver -ErrorAction SilentlyContinue)) { Add-PrinterDriver -Name $driver }
    }
  }
} catch { [Console]::Write($step + ': ' + $_.Exception.Message); exit 1 }`

func powershell(script string) error {
	raw := []byte{}
	for _, c := range utf16.Encode([]rune(script)) {
		raw = binary.LittleEndian.AppendUint16(raw, c)
	}
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return err
	}
	cmd := exec.Command(filepath.Join(system, `WindowsPowerShell\v1.0\powershell.exe`), "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", base64.StdEncoding.EncodeToString(raw))
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	if out, err := cmd.Output(); err != nil {
		return fmt.Errorf("%s (%w)", clip(strings.TrimSpace(string(out)), 600), err)
	}
	return nil
}

// Exit codes of the copy that has the administrator's rights
const (
	printerOK = iota
	printerFailed
	printerNoService
	printerNoDriver
)

func printerResult(file string) string { return filepath.Join(filepath.Dir(file), "setup.txt") }

// printerSetup is the whole work of that copy.
func printerSetup(file string) {
	os.MkdirAll(filepath.Dir(file), 0o700)
	code := printerOK
	err := addPrinter(file, printerDriver)
	if err != nil {
		first := err
		if err = powershell(preparePrinting); err == nil {
			err = addPrinter(file, printerDriver)
		}
		if err != nil {
			code = printerFailed
			switch text := err.Error(); {
			case strings.HasPrefix(text, "service"):
				code = printerNoService
			case strings.HasPrefix(text, "driver"), errors.Is(err, windows.ERROR_UNKNOWN_PRINTER_DRIVER):
				code = printerNoDriver
			}
			err = fmt.Errorf("%w; %w", first, err)
		}
	}
	text := "ok"
	if err != nil {
		text = err.Error()
	}
	os.WriteFile(printerResult(file), []byte(text), 0o600)
	os.Exit(code)
}

// askPrinter adds the printer after Windows asks the user, and says what went wrong.
func askPrinter(file string) (problem string) {
	os.Remove(printerResult(file))
	code, err := runAdmin(`-add-printer "` + file + `"`)
	if errors.Is(err, windows.ERROR_CANCELLED) {
		return "لم تُعطَ موافقة ويندوز، فلم تُثبَّت الطابعة. اضغط الزر مرة أخرى ثم اختر «نعم» في نافذة ويندوز."
	}
	if err != nil {
		log.Print("printer: ", err)
		return "تعذّر طلب موافقة ويندوز: " + err.Error()
	}
	detail, _ := os.ReadFile(printerResult(file))
	log.Printf("printer: code %d, %s", code, detail)
	switch {
	case code == printerNoService:
		return "خدمة الطباعة في ويندوز متوقفة ولم يمكن تشغيلها. افتح «الخدمات» في ويندوز، وشغّل Print Spooler، ثم حاول مرة أخرى."
	case code == printerNoDriver:
		return "طابعة ويندوز Microsoft Print to PDF غير موجودة على هذا الجهاز، وتعذّرت إعادتها. حدّث ويندوز، ثم فعّلها من «ميزات ويندوز الاختيارية»، ثم حاول مرة أخرى."
	case code != printerOK || !hasPrinter():
		return "تعذّر تثبيت الطابعة: " + clip(string(detail), 300)
	}
	return ""
}
