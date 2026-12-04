package engine

import (
	"context"
	"fmt"
	"image"
	"os"
	"time"

	"timelapse-queue/filebrowse"
	"timelapse-queue/process"
)

// TODO not a huge fan of this interface being here...
type Config interface {
	// The basename for the output timelapse.
	GetFilename() string
	// The basename for the output debug file.
	GetDebugFilename() string
	// The desired cropping region.
	GetRegion() image.Rectangle
	// The rotation to be applied
	GetRotate() int
	// Gets the start & end of the sequence.
	GetStartEnd() (int, int)
	// Gets the skip of the sequence.
	GetSkip() int
	// The output video FPS.
	GetFPS() int

	// Gets the expected number of output frames in the sequence (to compute progress)
	GetExpectedFrames() int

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
	StartFrame, EndFrame   int
	Skip                   int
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

func getSampleImageBounds(pctx context.Context, t filebrowse.ITimelapse, start int) (image.Rectangle, error) {
	ctx, cancelf := context.WithTimeout(pctx, 10*time.Second)
	defer cancelf()
	imagec, errc := filebrowse.Images(ctx, t, start, 0, 1)
	select {
	case img := <-imagec:
		return img.Rect, nil
	case err := <-errc:
		return image.Rectangle{}, err
	}
}

func (f *baseConfig) Validate(ctx context.Context, t filebrowse.ITimelapse) error {
	if f.OutputName == "" {
		return fmt.Errorf("missing output filename")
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

	outp, err := f.GetOutputProfile()
	if err != nil {
		return err
	}

	rot := f.GetRotate()
	if rot > 180 || rot < -180 {
		return fmt.Errorf("Rotation must be between -180 and 180 degrees")
	}

	r := f.GetRegion()
	if r.Dx() < outp.Width || r.Dy() < outp.Height {
		return fmt.Errorf("selected region must be at least %d x %d", outp.Width, outp.Height)
	}
	ir, err := getSampleImageBounds(ctx, t, f.StartFrame)
	if err != nil {
		return fmt.Errorf("failed to load sample frame: %v", err)
	}

	ir = process.SizeAfterRotate(ir, rot)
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
		smax := (f.EndFrame - f.StartFrame + 1) / f.GetSkip()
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
		if est := eff.EstimateMemoryBytes(outp.Width, outp.Height); est > MaxEffectMemoryBytes {
			if f.StackMode == process.EffectMotionBlurAvg {
				return fmt.Errorf(
					"this frame window (%d) is too large for %dx%d processing; try a smaller window or switch to Smooth ND",
					f.StackWindow, outp.Width, outp.Height,
				)
			}
			return fmt.Errorf(
				"this frame window (%d) is too large for %dx%d processing; try a smaller window",
				f.StackWindow, outp.Width, outp.Height,
			)
		}
	}

	if _, err := os.Stat(t.GetOutputFullPath(f.GetFilename())); err == nil {
		return fmt.Errorf("the output file %v already exists", f.GetFilename())
	}

	if f.RenameOnly {
		if f.Stack {
			return fmt.Errorf("Stacking unsupported with rename")
		}
		if f.Deflicker {
			return fmt.Errorf("Auto-deflicker unsupported with rename")
		}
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

func (f *baseConfig) GetExpectedFrames() int {
	frames := f.EndFrame + 1 - f.StartFrame
	if f.Skip > 1 {
		frames = frames / f.Skip
	}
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
