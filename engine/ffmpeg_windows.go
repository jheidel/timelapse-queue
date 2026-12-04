//go:build windows

package engine

import (
	"os/exec"
	"syscall"
)

func configureFFmpegCmd(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
}

func interruptFFmpegCmd(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil {
		return nil
	}
	// Go does not support os.Interrupt via Process.Signal on Windows.
	return cmd.Process.Kill()
}
