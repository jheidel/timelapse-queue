//go:build !windows

package filebrowse

import "runtime"

func listLogicalDrives() []string {
	return nil
}

// shouldSkipChildPeek reports whether peeking into a direct child of root
// should be skipped to avoid traversing virtual kernel filesystems (e.g. /proc).
func shouldSkipChildPeek(dirFullPath, childName string) bool {
	if runtime.GOOS == "linux" && dirFullPath == "/" {
		switch childName {
		case "proc", "sys", "dev":
			return true
		}
	}
	return false
}
