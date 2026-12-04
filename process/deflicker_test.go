package process

import (
	"context"
	"image"
	"image/color"
	"math"
	"testing"
)

func runDeflickerFrames(t *testing.T, frames []*image.RGBA) []*image.RGBA {
	t.Helper()
	ctx := context.Background()
	in := make(chan *image.RGBA, len(frames))
	for _, f := range frames {
		in <- f
	}
	close(in)
	errc := make(chan error, 1)
	outc, _ := NewDeflicker().Process(ctx, in, errc)
	var out []*image.RGBA
	for img := range outc {
		out = append(out, img)
	}
	return out
}

func deflickerSolidRGBA(w, h int, c color.RGBA) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, c)
		}
	}
	return img
}

func makeGrayLinearFrame(w, h int, linVal float64) *image.RGBA {
	v := linear16ToSRGB(uint32(math.Round(linVal)))
	return deflickerSolidRGBA(w, h, color.RGBA{v, v, v, 255})
}

func TestDeflickerDampensAlternatingFlicker(t *testing.T) {
	// Alternating ±10% exposure flicker around mid-gray linear luminance 16000.
	const base = 16000.0
	var frames []*image.RGBA
	for i := 0; i < 30; i++ {
		mult := 1.10
		if i%2 == 1 {
			mult = 0.90
		}
		frames = append(frames, makeGrayLinearFrame(16, 16, base*mult))
	}

	out := runDeflickerFrames(t, frames)
	if len(out) != len(frames) {
		t.Fatalf("got %d frames, want %d", len(out), len(frames))
	}

	// Compare frame-to-frame luminance swings over frames 10..29.
	var inSwing, outSwing float64
	for i := 11; i < len(frames); i++ {
		inSwing += math.Abs(meanLinearLuminance(frames[i]) - meanLinearLuminance(frames[i-1]))
		outSwing += math.Abs(meanLinearLuminance(out[i]) - meanLinearLuminance(out[i-1]))
	}
	if outSwing >= inSwing*0.30 {
		t.Fatalf("expected >70%% flicker reduction: inSwing=%.1f outSwing=%.1f", inSwing, outSwing)
	}
}

func TestDeflickerTracksSmoothSunriseRampWithoutDrift(t *testing.T) {
	// Smooth +2% per frame sunrise ramp from 4000 to ~30000 linear luminance.
	var frames []*image.RGBA
	y := 4000.0
	for i := 0; i < 40; i++ {
		frames = append(frames, makeGrayLinearFrame(16, 16, y))
		y *= 1.02
	}
	out := runDeflickerFrames(t, frames)

	// After warmup, output luminance should remain close to the natural ramp
	// (within 5% rather than severely lagging behind) and strictly increasing.
	for i := 25; i < len(out); i++ {
		got := meanLinearLuminance(out[i])
		want := meanLinearLuminance(frames[i])
		relErr := math.Abs(got-want) / want
		if relErr > 0.05 {
			t.Fatalf("frame %d drifted from smooth ramp: got=%.1f want=%.1f relErr=%.3f", i, got, want, relErr)
		}
		if i > 25 && got <= meanLinearLuminance(out[i-1]) {
			t.Fatalf("sunrise ramp not monotonic at frame %d: prev=%.1f cur=%.1f", i, meanLinearLuminance(out[i-1]), got)
		}
	}
}

func TestDeflickerPreservesConstantSceneAndDarkFrames(t *testing.T) {
	// Constant scene should be untouched; pure black frames must not blow up.
	var frames []*image.RGBA
	for i := 0; i < 6; i++ {
		frames = append(frames, deflickerSolidRGBA(12, 12, color.RGBA{120, 140, 160, 255}))
	}
	out := runDeflickerFrames(t, frames)
	for i, img := range out {
		c := img.RGBAAt(4, 4)
		if c.R != 120 || c.G != 140 || c.B != 160 {
			t.Fatalf("frame %d altered constant color: got %v", i, c)
		}
	}

	var dark []*image.RGBA
	for i := 0; i < 4; i++ {
		dark = append(dark, deflickerSolidRGBA(12, 12, color.RGBA{0, 0, 0, 255}))
	}
	outDark := runDeflickerFrames(t, dark)
	for i, img := range outDark {
		c := img.RGBAAt(4, 4)
		if c.R != 0 || c.G != 0 || c.B != 0 {
			t.Fatalf("dark frame %d altered: got %v", i, c)
		}
	}
}
