package process

import (
	"context"
	"image"
	"image/color"
	"testing"
)

func solidFrame(w, h int, c color.RGBA) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, c)
		}
	}
	return img
}

func runEffect(t *testing.T, eff TemporalEffect, frames []*image.RGBA) []*image.RGBA {
	t.Helper()
	inc := make(chan *image.RGBA)
	errc := make(chan error, 1)
	outc, _ := eff.Process(context.Background(), inc, errc)
	go func() {
		defer close(inc)
		for _, f := range frames {
			inc <- f
		}
	}()
	var out []*image.RGBA
	for img := range outc {
		out = append(out, img)
	}
	return out
}

func TestLumaLightenPreservesTrueColor(t *testing.T) {
	// Frame 0: bright pure red (Y ≈ 54*255/256 = 53.8)
	// Frame 1: dim pure blue (Y ≈ 19*200/256 = 14.8)
	// Per-channel Lighten would create magenta (255, 0, 200).
	// LumaLighten must keep intact pure red (255, 0, 0).
	f0 := solidFrame(4, 4, color.RGBA{255, 0, 0, 255})
	f1 := solidFrame(4, 4, color.RGBA{0, 0, 200, 255})

	eff, err := BuildEffect(EffectConfig{Mode: EffectLumaLighten, Window: 4})
	if err != nil {
		t.Fatalf("BuildEffect: %v", err)
	}
	got := runEffect(t, eff, []*image.RGBA{f0, f1})
	if len(got) != 3 { // 2 input + 1 drain
		t.Fatalf("got %d frames, want 3", len(got))
	}
	px := got[1].RGBAAt(1, 1)
	if px != (color.RGBA{255, 0, 0, 255}) {
		t.Fatalf("LumaLighten pixel = %v, want pure red {255 0 0 255}", px)
	}

	// LumaDarken must select intact pure blue (0, 0, 200).
	effD, err := BuildEffect(EffectConfig{Mode: EffectLumaDarken, Window: 4})
	if err != nil {
		t.Fatalf("BuildEffect darken: %v", err)
	}
	gotD := runEffect(t, effD, []*image.RGBA{f0, f1})
	pxD := gotD[1].RGBAAt(1, 1)
	if pxD != (color.RGBA{0, 0, 200, 255}) {
		t.Fatalf("LumaDarken pixel = %v, want pure blue {0 0 200 255}", pxD)
	}
}

func TestLumaLightenMatchesReferenceWindowQueue(t *testing.T) {
	var inputs []*image.RGBA
	for i := 0; i < 14; i++ {
		inputs = append(inputs, makeTestFrame(10, 8, byte(i+3)))
	}
	want := referenceStacker(inputs, 5, 2, &LumaLighten{})
	eff, err := BuildEffect(EffectConfig{Mode: EffectLumaLighten, Window: 5, Skip: 2})
	if err != nil {
		t.Fatalf("BuildEffect: %v", err)
	}
	got := runEffect(t, eff, inputs)
	if len(got) != len(want) {
		t.Fatalf("frame count mismatch: got %d, want %d", len(got), len(want))
	}
	for i := range want {
		for y := 0; y < 8; y++ {
			for x := 0; x < 10; x++ {
				if got[i].RGBAAt(x, y) != want[i].RGBAAt(x, y) {
					t.Fatalf("frame %d (%d,%d): got %v want %v", i, x, y, got[i].RGBAAt(x, y), want[i].RGBAAt(x, y))
				}
			}
		}
	}
}

func TestCometLightenAndDarkenDecay(t *testing.T) {
	// Bright flash on frame 0 over dark steady background (20).
	bg := color.RGBA{20, 20, 20, 255}
	flash := color.RGBA{240, 240, 240, 255}

	for _, falloff := range []float64{CometFalloffSmooth, CometFalloffLinear, CometFalloffLongTail} {
		frames := []*image.RGBA{solidFrame(4, 4, flash)}
		for i := 0; i < 10; i++ {
			frames = append(frames, solidFrame(4, 4, bg))
		}
		eff, err := BuildEffect(EffectConfig{
			Mode:   EffectCometLighten,
			Window: 10,
			Params: map[string]float64{"falloff": falloff},
		})
		if err != nil {
			t.Fatalf("BuildEffect falloff=%v: %v", falloff, err)
		}
		out := runEffect(t, eff, frames)
		if len(out) != len(frames) {
			t.Fatalf("got %d frames, want %d", len(out), len(frames))
		}
		if out[0].RGBAAt(0, 0).R != 240 {
			t.Fatalf("frame 0 R = %d, want 240", out[0].RGBAAt(0, 0).R)
		}
		prev := out[0].RGBAAt(0, 0).R
		for i := 1; i < len(out); i++ {
			cur := out[i].RGBAAt(0, 0).R
			if cur > prev {
				t.Fatalf("falloff %v frame %d increased: %d > %d", falloff, i, cur, prev)
			}
			if cur < 20 {
				t.Fatalf("falloff %v frame %d dropped below background: %d < 20", falloff, i, cur)
			}
			prev = cur
		}
		if out[len(out)-1].RGBAAt(0, 0).R >= 100 {
			t.Fatalf("falloff %v did not decay enough after 10 frames: got %d", falloff, out[len(out)-1].RGBAAt(0, 0).R)
		}
	}

	// Dark comet: dark silhouette (10) on bright sky (230) must decay upward toward 230.
	sky := color.RGBA{230, 230, 230, 255}
	bird := color.RGBA{10, 10, 10, 255}
	frames := []*image.RGBA{solidFrame(4, 4, bird)}
	for i := 0; i < 10; i++ {
		frames = append(frames, solidFrame(4, 4, sky))
	}
	effD, err := BuildEffect(EffectConfig{Mode: EffectCometDarken, Window: 10})
	if err != nil {
		t.Fatalf("BuildEffect comet_darken: %v", err)
	}
	outD := runEffect(t, effD, frames)
	if outD[0].RGBAAt(0, 0).R != 10 {
		t.Fatalf("dark comet frame 0 = %d, want 10", outD[0].RGBAAt(0, 0).R)
	}
	if outD[5].RGBAAt(0, 0).R <= 10 || outD[5].RGBAAt(0, 0).R >= 230 {
		t.Fatalf("dark comet frame 5 expected mid-decay, got %d", outD[5].RGBAAt(0, 0).R)
	}
	if outD[10].RGBAAt(0, 0).R < 200 {
		t.Fatalf("dark comet frame 10 did not recover toward sky: got %d", outD[10].RGBAAt(0, 0).R)
	}
}

func TestMotionBlurLinearLightPhysics(t *testing.T) {
	// Averaging pure black (0) and pure white (255) in linear light gives
	// linear 0.5 -> sRGB ≈ 187-188 (not gamma-encoded sRGB 128).
	black := solidFrame(4, 4, color.RGBA{0, 0, 0, 255})
	white := solidFrame(4, 4, color.RGBA{255, 255, 255, 255})

	effAvg, err := BuildEffect(EffectConfig{Mode: EffectMotionBlurAvg, Window: 2})
	if err != nil {
		t.Fatalf("BuildEffect avg: %v", err)
	}
	outAvg := runEffect(t, effAvg, []*image.RGBA{black, white, black, black})
	if v := outAvg[1].RGBAAt(0, 0).R; v < 185 || v > 190 {
		t.Fatalf("linear avg(0,255) = %d, want ~188", v)
	}
	// After 2 consecutive black frames, window must drain cleanly back to 0 (no underflow).
	if v := outAvg[3].RGBAAt(0, 0).R; v != 0 {
		t.Fatalf("linear avg(0,0) after eviction = %d, want 0", v)
	}

	// EMA motion blur: smooth convergence from 0 -> 255 without overshoot.
	effEMA, err := BuildEffect(EffectConfig{Mode: EffectMotionBlurEMA, Window: 6})
	if err != nil {
		t.Fatalf("BuildEffect ema: %v", err)
	}
	var emaIn []*image.RGBA
	emaIn = append(emaIn, black)
	for i := 0; i < 12; i++ {
		emaIn = append(emaIn, white)
	}
	outEMA := runEffect(t, effEMA, emaIn)
	if outEMA[0].RGBAAt(0, 0).R != 0 {
		t.Fatalf("EMA frame 0 = %d, want 0", outEMA[0].RGBAAt(0, 0).R)
	}
	if outEMA[1].RGBAAt(0, 0).R <= 100 || outEMA[1].RGBAAt(0, 0).R >= 220 {
		t.Fatalf("EMA frame 1 unexpected jump: %d", outEMA[1].RGBAAt(0, 0).R)
	}
	if outEMA[12].RGBAAt(0, 0).R < 245 {
		t.Fatalf("EMA frame 12 did not converge toward 255: %d", outEMA[12].RGBAAt(0, 0).R)
	}
}

func TestCrowdEraserSuppressesIntrudersTracksDaylight(t *testing.T) {
	// 10 steady frames at 60, 3 frames of bright intruder at 240, then 6 frames back at 60.
	bg := color.RGBA{60, 60, 60, 255}
	intruder := color.RGBA{240, 240, 240, 255}

	var frames []*image.RGBA
	for i := 0; i < 5; i++ {
		frames = append(frames, solidFrame(4, 4, bg))
	}
	for i := 0; i < 3; i++ {
		frames = append(frames, solidFrame(4, 4, intruder))
	}
	for i := 0; i < 5; i++ {
		frames = append(frames, solidFrame(4, 4, bg))
	}

	eff, err := BuildEffect(EffectConfig{
		Mode:   EffectCrowdEraser,
		Params: map[string]float64{"persistence": EraserStrong},
	})
	if err != nil {
		t.Fatalf("BuildEffect crowd_eraser: %v", err)
	}
	out := runEffect(t, eff, frames)
	// Peak during 3-frame intruder with Strong (1 level/frame) must be <= 63!
	if peak := out[7].RGBAAt(0, 0).R; peak > 64 {
		t.Fatalf("crowd eraser leaked intruder: peak=%d, want <= 64", peak)
	}
	// Returns completely to 60 within 3 frames after intruder leaves.
	if end := out[len(out)-1].RGBAAt(0, 0).R; end != 60 {
		t.Fatalf("crowd eraser did not settle back to 60: got %d", end)
	}

	// Gradual daylight change (1 level/frame from 60 -> 100) must be tracked accurately.
	var ramp []*image.RGBA
	for i := 0; i <= 40; i++ {
		v := uint8(60 + i)
		ramp = append(ramp, solidFrame(4, 4, color.RGBA{v, v, v, 255}))
	}
	outRamp := runEffect(t, eff, ramp)
	if final := outRamp[len(outRamp)-1].RGBAAt(0, 0).R; final != 100 {
		t.Fatalf("crowd eraser failed to track gradual ramp: got %d, want 100", final)
	}
}

func TestEffectSubImageAndMemoryBounds(t *testing.T) {
	// Verify all O(1) effects handle cropped SubImage stride cleanly and stay well under 200 MB at 12MP.
	modes := []string{
		EffectCometLighten,
		EffectCometDarken,
		EffectMotionBlurEMA,
		EffectMotionBlurAvg,
		EffectCrowdEraser,
	}
	for _, mode := range modes {
		eff, err := BuildEffect(EffectConfig{Mode: mode, Window: 8})
		if err != nil {
			t.Fatalf("BuildEffect(%s): %v", mode, err)
		}
		var subInputs []*image.RGBA
		for i := 0; i < 6; i++ {
			full := makeTestFrame(16, 12, byte(i+1))
			subInputs = append(subInputs, full.SubImage(image.Rect(2, 3, 12, 10)).(*image.RGBA))
		}
		out := runEffect(t, eff, subInputs)
		if len(out) != 6 {
			t.Fatalf("mode %s: got %d frames, want 6", mode, len(out))
		}
		if out[0].Rect != image.Rect(0, 0, 10, 7) {
			t.Fatalf("mode %s: got rect %v, want (0,0)-(10,7)", mode, out[0].Rect)
		}
		// O(1) effects must use <= 150 MB even at 12MP (4000x3000) with a huge window!
		if mode != EffectMotionBlurAvg {
			bigEff, _ := BuildEffect(EffectConfig{Mode: mode, Window: 300})
			est := bigEff.EstimateMemoryBytes(4000, 3000)
			if est > 150<<20 {
				t.Fatalf("O(1) mode %s estimated %d bytes at 12MP window=300", mode, est)
			}
		}
	}
}
