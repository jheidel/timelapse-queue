//go:build !windows

package engine

import (
	"os"
	"os/exec"
)

func configureFFmpegCmd(cmd *exec.Cmd) {
	// No platform-specific process attributes needed on Unix.
}

func interruptFFmpegCmd(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil {
		return nil
	}
	return cmd.Process.Signal(os.Interrupt)
}
