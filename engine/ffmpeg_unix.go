//go:build !windows

package engine

import (
	"os"
	"os/exec"

	"timelapse-queue/util"
)

func configureFFmpegCmd(cmd *exec.Cmd) {
	util.ConfigureSubprocess(cmd)
}

func interruptFFmpegCmd(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil {
		return nil
	}
	return cmd.Process.Signal(os.Interrupt)
}
