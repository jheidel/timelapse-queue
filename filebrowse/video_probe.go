package filebrowse

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"timelapse-queue/util"

	cache "github.com/patrickmn/go-cache"
)

const (
	videoProbeTimeout  = 8 * time.Second
	videoProbeCacheTTL = 30 * time.Minute
	videoNegCacheTTL   = 15 * time.Second
	// Any valid video container header exceeds 64 bytes; reject empty/tiny stub
	// files immediately without spawning FFmpeg.
	minValidVideoBytes = 64
)

var (
	// Supported video container extensions (lowercase, without leading dot).
	// Intentionally excludes GoPro preview sidecar formats (.lrv, .thm).
	allowedVideoEXT = map[string]bool{
		"mp4":  true,
		"mov":  true,
		"mkv":  true,
		"avi":  true,
		"webm": true,
		"m4v":  true,
		"mts":  true,
		"m2ts": true,
		"ts":   true,
		"3gp":  true,
		"wmv":  true,
	}

	probeDurationRE    = regexp.MustCompile(`Duration:\s+(\d+):(\d+):(\d+(?:\.\d+)?)`)
	probeVideoStreamRE = regexp.MustCompile(`^\s*Stream #\d+:\d+.*:\s+Video:\s+([a-zA-Z0-9_]+)(.*)$`)
	probeAnyStreamRE   = regexp.MustCompile(`^\s*Stream #\d+:\d+`)
	probeResRE         = regexp.MustCompile(`,\s*(\d{2,5})x(\d{2,5})(?:[\s,\[]|$)`)
	probeFPSRE         = regexp.MustCompile(`(\d+(?:\.\d+)?)\s+fps\b`)
	probeTBRRE         = regexp.MustCompile(`(\d+(?:\.\d+)?)\s+tbr\b`)
	probeDisplayRotRE  = regexp.MustCompile(`(?i)display\s*matrix:\s+rotation of\s+(-?\d+(?:\.\d+)?)\s+degrees`)
	probeTagRotRE      = regexp.MustCompile(`^\s*rotate\s*:\s*(-?\d+)\s*$`)
)

// IsVideoFilename reports whether name has a supported video container extension.
func IsVideoFilename(name string) bool {
	ext := strings.ToLower(strings.TrimPrefix(filepath.Ext(name), "."))
	return allowedVideoEXT[ext]
}

// VideoMeta holds probed stream metadata for a single video file.
// Width and Height reflect the post-autorotate display orientation that FFmpeg
// produces when decoding frames.
type VideoMeta struct {
	DurationSec float64
	SourceFPS   float64
	Width       int
	Height      int
	Rotation    int // Normalized displaymatrix rotation (0, 90, 180, 270)
	VideoCodec  string
	FrameCount  int
}

type videoProbeCacheEntry struct {
	meta *VideoMeta
	err  error
}

func videoProbeCacheKey(absPath string, size, modTimeNano int64) string {
	return fmt.Sprintf("%s|%d|%d", absPath, size, modTimeNano)
}

// parseFFmpegProbeOutput extracts VideoMeta from `ffmpeg -hide_banner -i <file>` stderr.
func parseFFmpegProbeOutput(stderr string) (*VideoMeta, error) {
	var durationSec float64
	if m := probeDurationRE.FindStringSubmatch(stderr); len(m) == 4 {
		h, _ := strconv.ParseFloat(m[1], 64)
		mi, _ := strconv.ParseFloat(m[2], 64)
		s, _ := strconv.ParseFloat(m[3], 64)
		durationSec = h*3600 + mi*60 + s
	}

	var (
		foundVideo bool
		inVideo    bool
		codec      string
		width      int
		height     int
		fps        float64
		rotDeg     int
	)

	for _, rawLine := range strings.Split(stderr, "\n") {
		line := strings.TrimRight(rawLine, "\r")
		if m := probeVideoStreamRE.FindStringSubmatch(line); len(m) == 3 {
			// Skip embedded album cover / thumbnail streams.
			if strings.Contains(strings.ToLower(line), "attached pic") {
				inVideo = false
				continue
			}
			if foundVideo {
				// Keep the primary (first non-attached-pic) video stream.
				inVideo = false
				continue
			}
			details := m[2]
			rm := probeResRE.FindStringSubmatch(details)
			if len(rm) != 3 {
				continue
			}
			w, wErr := strconv.Atoi(rm[1])
			h, hErr := strconv.Atoi(rm[2])
			if wErr != nil || hErr != nil || w <= 0 || h <= 0 {
				continue
			}
			codec = m[1]
			width = w
			height = h
			if fm := probeFPSRE.FindStringSubmatch(details); len(fm) == 2 {
				if v, err := strconv.ParseFloat(fm[1], 64); err == nil && v > 0 && v <= 1000 {
					fps = v
				}
			}
			if fps <= 0 {
				if tm := probeTBRRE.FindStringSubmatch(details); len(tm) == 2 {
					if v, err := strconv.ParseFloat(tm[1], 64); err == nil && v > 0 && v <= 1000 {
						fps = v
					}
				}
			}
			foundVideo = true
			inVideo = true
			continue
		}

		if probeAnyStreamRE.MatchString(line) {
			inVideo = false
			continue
		}

		if inVideo {
			if dm := probeDisplayRotRE.FindStringSubmatch(line); len(dm) == 2 {
				if deg, err := strconv.ParseFloat(dm[1], 64); err == nil {
					rotDeg = normalizeRightAngle(deg)
				}
			} else if tm := probeTagRotRE.FindStringSubmatch(line); len(tm) == 2 {
				if deg, err := strconv.ParseFloat(tm[1], 64); err == nil {
					rotDeg = normalizeRightAngle(deg)
				}
			}
		}
	}

	if !foundVideo {
		return nil, errors.New("no video stream found")
	}
	if durationSec <= 0 {
		return nil, errors.New("video duration unavailable or zero")
	}
	if fps <= 0 {
		fps = 30.0
	}

	// FFmpeg auto-rotates frames by default during decoding; swap Width/Height
	// for 90/270-degree displaymatrix metadata so dimensions match decoded RGBA.
	if rotDeg == 90 || rotDeg == 270 {
		width, height = height, width
	}

	frameCount := int(math.Round(durationSec * fps))
	if frameCount < 1 {
		frameCount = 1
	}

	return &VideoMeta{
		DurationSec: durationSec,
		SourceFPS:   fps,
		Width:       width,
		Height:      height,
		Rotation:    rotDeg,
		VideoCodec:  codec,
		FrameCount:  frameCount,
	}, nil
}

func normalizeRightAngle(deg float64) int {
	a := int(math.Round(deg)) % 360
	if a < 0 {
		a += 360
	}
	switch {
	case a >= 45 && a < 135:
		return 90
	case a >= 135 && a < 225:
		return 180
	case a >= 225 && a < 315:
		return 270
	default:
		return 0
	}
}

func (f *FileBrowser) probeVideo(ctx context.Context, absPath string, fileSize, modTimeNano int64) (*VideoMeta, error) {
	if fileSize == 0 && modTimeNano == 0 {
		info, err := os.Stat(absPath)
		if err != nil {
			return nil, err
		}
		fileSize = info.Size()
		modTimeNano = info.ModTime().UnixNano()
	}
	key := videoProbeCacheKey(absPath, fileSize, modTimeNano)
	if f != nil && f.videoProbeCache != nil {
		if cached, found := f.videoProbeCache.Get(key); found {
			entry := cached.(videoProbeCacheEntry)
			return entry.meta, entry.err
		}
	}
	if fileSize < minValidVideoBytes {
		err := errors.New("video file too small")
		if f != nil && f.videoProbeCache != nil {
			f.videoProbeCache.Set(key, videoProbeCacheEntry{err: err}, videoNegCacheTTL)
		}
		return nil, err
	}

	ffmpegBin, err := util.LocateFFmpeg()
	if err != nil {
		return nil, fmt.Errorf("ffmpeg not found: %w", err)
	}

	if ctx == nil {
		ctx = context.Background()
	}
	probeCtx, cancel := context.WithTimeout(ctx, videoProbeTimeout)
	defer cancel()

	cmd := exec.CommandContext(probeCtx, ffmpegBin, "-hide_banner", "-i", absPath)
	util.ConfigureSubprocess(cmd)
	var stderrBuf bytes.Buffer
	cmd.Stderr = &stderrBuf

	// `ffmpeg -i <file>` with no output exits non-zero; inspect stderr output.
	runErr := cmd.Run()
	if probeCtx.Err() != nil {
		return nil, fmt.Errorf("video probe timed out: %w", probeCtx.Err())
	}

	meta, parseErr := parseFFmpegProbeOutput(stderrBuf.String())
	if parseErr != nil {
		if runErr != nil && stderrBuf.Len() == 0 {
			parseErr = runErr
		}
		if f != nil && f.videoProbeCache != nil {
			f.videoProbeCache.Set(key, videoProbeCacheEntry{err: parseErr}, videoNegCacheTTL)
		}
		return nil, parseErr
	}

	if f != nil && f.videoProbeCache != nil {
		f.videoProbeCache.Set(key, videoProbeCacheEntry{meta: meta}, cache.DefaultExpiration)
	}
	return meta, nil
}
