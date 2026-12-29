package main

import (
	"net/url"
	"unsafe"

	"golang.org/x/sys/windows"
)

var winhttp = windows.NewLazySystemDLL("winhttp.dll")

// systemProxy is the proxy that Windows itself would use for this address,
// also when a script of the network decides it. Nil means none.
func systemProxy(address string) *url.URL {
	var ie struct { // WINHTTP_CURRENT_USER_IE_PROXY_CONFIG
		detect             int32
		script, proxy, but *uint16
	}
	if r, _, _ := winhttp.NewProc("WinHttpGetIEProxyConfigForCurrentUser").Call(uintptr(unsafe.Pointer(&ie))); r == 0 {
		return nil
	}
	defer freeGlobal(ie.script, ie.proxy, ie.but)
	if ie.detect != 0 || ie.script != nil {
		h, _, _ := winhttp.NewProc("WinHttpOpen").Call(0, 1, 0, 0, 0)
		if h != 0 {
			defer winhttp.NewProc("WinHttpCloseHandle").Call(h)
			opts := struct { // WINHTTP_AUTOPROXY_OPTIONS
				flags, detect uint32
				script        *uint16
				reserved      uintptr
				reserved2     uint32
				logon         int32
			}{script: ie.script, logon: 1}
			if ie.script != nil {
				opts.flags |= 2
			}
			if ie.detect != 0 {
				opts.flags, opts.detect = opts.flags|1, 3
			}
			var got struct { // WINHTTP_PROXY_INFO
				access     uint32
				proxy, but *uint16
			}
			if r, _, _ := winhttp.NewProc("WinHttpGetProxyForUrl").Call(h, uintptr(unsafe.Pointer(u16(address))), uintptr(unsafe.Pointer(&opts)), uintptr(unsafe.Pointer(&got))); r != 0 {
				defer freeGlobal(got.proxy, got.but)
				if got.access == 3 {
					return parseProxy(windows.UTF16PtrToString(got.proxy))
				}
				return nil
			}
		}
	}
	return parseProxy(windows.UTF16PtrToString(ie.proxy))
}

func freeGlobal(list ...*uint16) {
	for _, p := range list {
		if p != nil {
			windows.LocalFree(windows.Handle(unsafe.Pointer(p))) // the same as GlobalFree
		}
	}
}
