//go:build windows

package util

import (
	"os/exec"
	"syscall"
)

// ConfigureSubprocess hides console windows for helper subprocesses (such as
// ffmpeg) launched by the GUI desktop backend on Windows.
func ConfigureSubprocess(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
}
