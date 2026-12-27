package main

import (
	"os"
	"path/filepath"
	"syscall"

	"golang.org/x/sys/windows"
)

// drivePlaces are the person's own folders and the drives.
func drivePlaces() (list []entry) {
	for _, f := range []*windows.KNOWNFOLDERID{windows.FOLDERID_Desktop, windows.FOLDERID_Downloads, windows.FOLDERID_Documents, windows.FOLDERID_Pictures, windows.FOLDERID_Videos} {
		if dir, err := windows.KnownFolderPath(f, 0); err == nil {
			list = append(list, entry{Name: filepath.Base(dir), Path: dir, Dir: true})
		}
	}
	drives, _ := windows.GetLogicalDrives()
	for i := range 26 {
		if drives&(1<<i) == 0 {
			continue
		}
		root := string(rune('A'+i)) + `:\`
		if t := windows.GetDriveType(u16(root)); t == windows.DRIVE_NO_ROOT_DIR || t == windows.DRIVE_CDROM {
			continue
		}
		list = append(list, entry{Name: root, Path: root, Dir: true})
	}
	return
}

func hiddenFile(_ string, st os.FileInfo) bool {
	d, ok := st.Sys().(*syscall.Win32FileAttributeData)
	return ok && d.FileAttributes&(windows.FILE_ATTRIBUTE_HIDDEN|windows.FILE_ATTRIBUTE_SYSTEM) != 0
}
