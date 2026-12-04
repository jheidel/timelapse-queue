//go:build windows

package filebrowse

import "os"

// listLogicalDrives enumerates accessible Windows drive letters (e.g. "C:\", "D:\").
func listLogicalDrives() []string {
	var drives []string
	for c := 'A'; c <= 'Z'; c++ {
		root := string(c) + `:\`
		if info, err := os.Stat(root); err == nil && info.IsDir() {
			drives = append(drives, root)
		}
	}
	return drives
}

func shouldSkipChildPeek(dirFullPath, childName string) bool {
	return false
}
