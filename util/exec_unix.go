//go:build !windows

package util

import "os/exec"

// ConfigureSubprocess applies OS-specific attributes to helper subprocesses
// (such as ffmpeg). No special attributes are needed on Unix.
func ConfigureSubprocess(cmd *exec.Cmd) {}
