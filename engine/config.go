package engine

import (
	"context"
	"fmt"
	"image"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"timelapse-queue/filebrowse"
	"timelapse-queue/process"
)

// Config defines the conversion settings for a timelapse job.
type Config interface {
	// The basename for the output timelapse.
	GetFilename() string
	// The basename for the output debug file.
	GetDebugFilename() string
	// Optional API-relative output directory; empty saves alongside the source.
	GetOutputDir() string
	// The desired cropping region.
	GetRegion() image.Rectangle
	// The rotation to be applied
	GetRotate() int
	// Gets the start & end of the sequence.
	GetStartEnd() (int, int)
	// Gets the skip of the sequence.
	GetSkip() int
	// Gets the time-based extraction interval in seconds (> 0 for video interval mode).
	GetExtractIntervalSec() float64
	// Returns the unified frame stream options for ITimelapse.OpenFrameStream.
	GetStreamOptions() filebrowse.FrameStreamOptions
	// The output video FPS.
	GetFPS() int

	// Gets the expected number of output frames in the sequence (to compute progress).
	GetExpectedFrames(t filebrowse.ITimelapse) int

	// Get convert options
	GetConvertOptions() *ConvertOptions

	// Gets the output profile for the conversion, i.e. the output resolution.
	GetOutputProfile() (*Profile, error)
}

type baseConfig struct {
	Path                   string
	X, Y, Width, Height    int
	Rotate                 int
	OutputName             string
	OutputDir              string `json:"OutputDir,omitempty"`
	StartFrame, EndFrame   int
	Skip                   int
	ExtractIntervalSec     float64 `json:"ExtractIntervalSec,omitempty"`
	SourceFPS              float64 `json:"SourceFPS,omitempty"`
	ProfileCPU, ProfileMem bool

	Stack             bool
	StackWindow       int
	StackSkipCount    int
	StackMode         string
	EffectParams      map[string]float64 `json:"EffectParams,omitempty"`
	Deflicker         bool               `json:"Deflicker,omitempty"`
	FrameRate         int
	OutputProfileName string

	RenameOnly bool
}

// MaxEffectMemoryBytes caps estimated peak working-set RAM for a single
// stacking/temporal effect stage so large 4K/12MP windows cannot OOM the server.
const MaxEffectMemoryBytes int64 = 1536 << 20 // 1.5 GiB

const minOriginalOutputDim = 64

func sameLocalPath(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	ca := filepath.Clean(a)
	cb := filepath.Clean(b)
	if ra, err := filepath.EvalSymlinks(ca); err == nil {
		ca = ra
	}
	if rb, err := filepath.EvalSymlinks(cb); err == nil {
		cb = rb
	}
	if runtime.GOOS == "windows" || runtime.GOOS == "darwin" {
		return strings.EqualFold(ca, cb)
	}
	return ca == cb
}

func (f *baseConfig) GetConvertOptions() *ConvertOptions {
	return &ConvertOptions{
		Stack:          f.Stack,
		StackWindow:    f.StackWindow,
		StackSkipCount: f.StackSkipCount,
		StackMode:      f.StackMode,
		EffectParams:   f.EffectParams,
		Deflicker:      f.Deflicker,
		ProfileCPU:     f.ProfileCPU,
		ProfileMem:     f.ProfileMem,
		RenameOnly:     f.RenameOnly,
	}
}

func (f *baseConfig) GetRegion() image.Rectangle {
	return image.Rectangle{
		Min: image.Point{
			X: f.X,
			Y: f.Y,
		},
		Max: image.Point{
			X: f.X + f.Width,
			Y: f.Y + f.Height,
		},
	}
}

func (f *baseConfig) GetRotate() int {
	return f.Rotate
}

func (f *baseConfig) GetExtractIntervalSec() float64 {
	return f.ExtractIntervalSec
}

func (f *baseConfig) GetStreamOptions() filebrowse.FrameStreamOptions {
	return filebrowse.FrameStreamOptions{
		StartFrame:         f.StartFrame,
		EndFrame:           f.EndFrame,
		Skip:               f.GetSkip(),
		ExtractIntervalSec: f.ExtractIntervalSec,
	}
}

func (f *baseConfig) expectedSourceFrames(t filebrowse.ITimelapse) int {
	rawCount := f.EndFrame + 1 - f.StartFrame
	if rawCount <= 0 {
		return 0
	}
	if f.ExtractIntervalSec > 0 {
		fps := f.SourceFPS
		if fps <= 0 && t != nil {
			fps = t.View().SourceFPS
		}
		if fps > 0 {
			durSec := float64(rawCount) / fps
			n := int(math.Floor(durSec/f.ExtractIntervalSec+1e-9)) + 1
			if n < 1 {
				n = 1
			}
			if n > rawCount {
				n = rawCount
			}
			return n
		}
	}
	if f.Skip > 1 {
		return rawCount / f.Skip
	}
	return rawCount
}

func (f *baseConfig) Validate(ctx context.Context, t filebrowse.ITimelapse) error {
	if f.OutputName == "" {
		return fmt.Errorf("missing output filename")
	}
	if f.OutputName == "." || f.OutputName == ".." || strings.ContainsAny(f.OutputName, `/\`) {
		return fmt.Errorf("invalid output filename %q", f.OutputName)
	}

	if f.StartFrame < 0 || f.StartFrame >= t.ImageCount() {
		return fmt.Errorf("start frame out of bounds")
	}
	if f.EndFrame < 0 || f.EndFrame >= t.ImageCount() {
		return fmt.Errorf("end frame out of bounds")
	}
	if f.StartFrame >= f.EndFrame {
		return fmt.Errorf("start frame must come before end frame")
	}
	if f.Skip < 0 || f.Skip >= (f.EndFrame-f.StartFrame) {
		return fmt.Errorf("invalid skip value %d", f.Skip)
	}
	if f.ExtractIntervalSec < 0 || math.IsNaN(f.ExtractIntervalSec) || math.IsInf(f.ExtractIntervalSec, 0) {
		return fmt.Errorf("invalid frame extraction interval")
	}
	if f.ExtractIntervalSec > 0 {
		if t.Kind() != filebrowse.KindVideo {
			return fmt.Errorf("time-based frame extraction is only supported for video inputs")
		}
		if f.Skip > 1 {
			return fmt.Errorf("cannot combine time-based frame extraction with frame skip")
		}
		view := t.View()
		if view.SourceFPS > 0 {
			f.SourceFPS = view.SourceFPS
		}
		if f.expectedSourceFrames(t) < 2 {
			return fmt.Errorf("extraction interval is too large for the selected range; choose a shorter interval")
		}
	} else if t.Kind() == filebrowse.KindVideo {
		if view := t.View(); view.SourceFPS > 0 {
			f.SourceFPS = view.SourceFPS
		}
	}

	outp, err := f.GetOutputProfile()
	if err != nil {
		return err
	}

	rot := f.GetRotate()
	if rot > 180 || rot < -180 {
		return fmt.Errorf("Rotation must be between -180 and 180 degrees")
	}

	r := f.GetRegion()
	outW, outH := outp.ResolveDimensions(r)
	if outp.IsOriginal() {
		if outW < minOriginalOutputDim || outH < minOriginalOutputDim {
			return fmt.Errorf("selected region must be at least %d x %d", minOriginalOutputDim, minOriginalOutputDim)
		}
	} else if r.Dx() < outp.Width || r.Dy() < outp.Height {
		return fmt.Errorf("selected region must be at least %d x %d", outp.Width, outp.Height)
	}

	origW, origH, err := t.FrameDimensions(ctx)
	if err != nil {
		return fmt.Errorf("failed to load sample frame: %v", err)
	}
	ir := process.SizeAfterRotate(image.Rect(0, 0, origW, origH), rot)
	if !(r.Min.X >= ir.Min.X && r.Min.Y >= ir.Min.Y &&
		r.Min.X <= ir.Max.X && r.Min.Y <= ir.Max.Y &&
		r.Max.X >= ir.Min.X && r.Max.Y >= ir.Min.Y &&
		r.Max.X <= ir.Max.X && r.Max.Y <= ir.Max.Y) {
		return fmt.Errorf("crop rectangle out of bounds of source image")
	}

	if f.ProfileCPU && f.ProfileMem {
		return fmt.Errorf("only one profile mode at a time is supported")
	}

	if f.Stack {
		smax := f.expectedSourceFrames(t)
		if !process.IsValidEffectMode(f.StackMode) {
			return fmt.Errorf("invalid stack mode %v", f.StackMode)
		}
		if process.UsesWindowQueue(f.StackMode) {
			if f.StackWindow < 0 || f.StackWindow > smax {
				return fmt.Errorf("stacking window out of range 0..%d", smax)
			}
			if f.StackSkipCount < 0 || f.StackSkipCount > smax || (f.StackWindow > 0 && f.StackSkipCount > f.StackWindow) {
				return fmt.Errorf("stacking skip count out of range")
			}
		} else if f.StackMode == process.EffectChromaticEcho {
			maxOff := smax / 2
			if maxOff < 1 {
				maxOff = 1
			}
			if f.StackWindow < 1 || f.StackWindow > maxOff {
				return fmt.Errorf("chromatic time separation out of range 1..%d", maxOff)
			}
		} else if f.StackMode != process.EffectCrowdEraser {
			if f.StackWindow < 2 || f.StackWindow > smax {
				return fmt.Errorf("effect window out of range 2..%d", smax)
			}
		}
		eff, err := process.BuildEffect(process.EffectConfig{
			Mode:   f.StackMode,
			Window: f.StackWindow,
			Skip:   f.StackSkipCount,
			Params: f.EffectParams,
		})
		if err != nil {
			return err
		}
		if est := eff.EstimateMemoryBytes(outW, outH); est > MaxEffectMemoryBytes {
			if f.StackMode == process.EffectMotionBlurAvg {
				return fmt.Errorf(
					"this frame window (%d) is too large for %dx%d processing; try a smaller window or switch to Smooth ND",
					f.StackWindow, outW, outH,
				)
			}
			return fmt.Errorf(
				"this frame window (%d) is too large for %dx%d processing; try a smaller window",
				f.StackWindow, outW, outH,
			)
		}
	}

	if f.RenameOnly {
		if t.Kind() != filebrowse.KindImages {
			return fmt.Errorf("rename-only mode is only supported for image sequences")
		}
		if f.GetOutputDir() != "" {
			return fmt.Errorf("custom output directory is not supported in rename-only mode")
		}
		if f.Stack {
			return fmt.Errorf("Stacking unsupported with rename")
		}
		if f.Deflicker {
			return fmt.Errorf("Auto-deflicker unsupported with rename")
		}
	}

	outFullPath, err := t.GetOutputFullPathInDir(f.GetOutputDir(), f.GetFilename())
	if err != nil {
		return fmt.Errorf("invalid output directory: %w", err)
	}
	for _, src := range t.SourcePaths() {
		if sameLocalPath(outFullPath, src) {
			return fmt.Errorf("output file %v cannot overwrite a source video file", f.GetFilename())
		}
	}
	if _, err := os.Stat(outFullPath); err == nil {
		return fmt.Errorf("the output file %v already exists", f.GetFilename())
	}

	return nil
}

func (f *baseConfig) GetFilename() string {
	if f.RenameOnly {
		// File extension will be added by rename converter.
		return f.OutputName
	}
	return f.OutputName + ".mp4"
}

func (f *baseConfig) GetDebugFilename() string {
	return f.GetFilename() + ".log"
}

func (f *baseConfig) GetOutputDir() string {
	return strings.TrimSpace(f.OutputDir)
}

func (f *baseConfig) GetStartEnd() (int, int) {
	return f.StartFrame, f.EndFrame
}

func (f *baseConfig) GetSkip() int {
	if f.Skip == 0 {
		return 1
	}
	return f.Skip
}

func (f *baseConfig) GetFPS() int {
	if f.FrameRate > 0 {
		return f.FrameRate
	}
	return 60
}

func (f *baseConfig) GetExpectedFrames(t filebrowse.ITimelapse) int {
	frames := f.expectedSourceFrames(t)
	if f.Stack {
		eff, err := process.BuildEffect(process.EffectConfig{
			Mode:   f.StackMode,
			Window: f.StackWindow,
			Skip:   f.StackSkipCount,
			Params: f.EffectParams,
		})
		if err == nil {
			frames += eff.ExtraOutputFrames(frames)
		}
	}
	return frames
}

func (f *baseConfig) GetOutputProfile() (*Profile, error) {
	return GetProfileByName(f.OutputProfileName)
}
