package process

import (
	"image"
	"image/color"
	"testing"
)

func TestAdditiveGlowAccumulatesExcessAndPreservesStaticScene(t *testing.T) {
	// Steady dim scene (40,40,40), then 2 bright flashes (220,220,220) -> crossing
	// flashes should bloom brighter than a single flash, while static pixels stay ~40!
	bg := solidFrame(4, 4, color.RGBA{40, 40, 40, 255})
	flash := solidFrame(4, 4, color.RGBA{220, 220, 220, 255})

	// Put flash ONLY on pixel (1,1), leaving (3,3) completely static.
	f1 := solidFrame(4, 4, color.RGBA{40, 40, 40, 255})
	f1.SetRGBA(1, 1, color.RGBA{220, 220, 220, 255})
	f2 := solidFrame(4, 4, color.RGBA{40, 40, 40, 255})
	f2.SetRGBA(1, 1, color.RGBA{220, 220, 220, 255})

	eff, err := BuildEffect(EffectConfig{
		Mode:   EffectAdditiveGlow,
		Window: 20,
		Params: map[string]float64{"intensity": GlowBalanced},
	})
	if err != nil {
		t.Fatalf("BuildEffect: %v", err)
	}
	out := runEffect(t, eff, []*image.RGBA{bg, f1, f2, bg, bg})
	_ = flash
	// Static pixel must stay 40 (no washout!).
	if got := out[4].RGBAAt(3, 3).R; got != 40 {
		t.Fatalf("static pixel drifted to %d, want 40", got)
	}
	// Second overlapping flash must glow brighter than first flash (additive energy!).
	if out[2].RGBAAt(1, 1).R <= out[1].RGBAAt(1, 1).R {
		t.Fatalf("overlapping flash did not brighten: f1=%d f2=%d", out[1].RGBAAt(1, 1).R, out[2].RGBAAt(1, 1).R)
	}
	// Trailing glow remains visible above background after flash ends, and decays smoothly.
	if out[3].RGBAAt(1, 1).R <= 60 {
		t.Fatalf("trailing glow vanished too fast: got %d", out[3].RGBAAt(1, 1).R)
	}
	if out[4].RGBAAt(1, 1).R >= out[3].RGBAAt(1, 1).R {
		t.Fatalf("trailing glow did not decay: f3=%d f4=%d", out[3].RGBAAt(1, 1).R, out[4].RGBAAt(1, 1).R)
	}
}

func TestChromaticEchoStaticNaturalAndMovingPrism(t *testing.T) {
	// Static background pixel (3,3) is neutral gray (120,120,120) across all frames.
	// Moving white dot visits (0,0) on frame 0, (1,0) on frame 2, (2,0) on frame 4.
	var frames []*image.RGBA
	for i := 0; i < 5; i++ {
		f := solidFrame(4, 4, color.RGBA{120, 120, 120, 255})
		switch i {
		case 0:
			f.SetRGBA(0, 0, color.RGBA{250, 250, 250, 255})
		case 2:
			f.SetRGBA(1, 0, color.RGBA{250, 250, 250, 255})
		case 4:
			f.SetRGBA(2, 0, color.RGBA{250, 250, 250, 255})
		}
		frames = append(frames, f)
	}

	eff, err := BuildEffect(EffectConfig{Mode: EffectChromaticEcho, Window: 2})
	if err != nil {
		t.Fatalf("BuildEffect: %v", err)
	}
	out := runEffect(t, eff, frames)
	last := out[4]
	// Static pixel must stay exact natural gray.
	if got := last.RGBAAt(3, 3); got != (color.RGBA{120, 120, 120, 255}) {
		t.Fatalf("static pixel = %v, want {120 120 120 255}", got)
	}
	// Moving dot at t=4 (2,0) -> Red peak (250,120,120)
	if got := last.RGBAAt(2, 0); got != (color.RGBA{250, 120, 120, 255}) {
		t.Fatalf("live pixel (2,0) = %v, want red shift {250 120 120 255}", got)
	}
	// Delayed dot at t=2 (1,0) -> Green peak (120,250,120)
	if got := last.RGBAAt(1, 0); got != (color.RGBA{120, 250, 120, 255}) {
		t.Fatalf("t-offset pixel (1,0) = %v, want green shift {120 250 120 255}", got)
	}
	// Delayed dot at t=0 (0,0) -> Blue peak (120,120,250)
	if got := last.RGBAAt(0, 0); got != (color.RGBA{120, 120, 250, 255}) {
		t.Fatalf("t-2*offset pixel (0,0) = %v, want blue shift {120 120 250 255}", got)
	}
}

func TestSlitScanDirectionsAndSlices(t *testing.T) {
	// Frame i has uniform brightness (i * 25).
	// On frame 5 with Left->Right span=6: left edge (x=0) samples newest frame (125),
	// right edge (x=7) samples oldest frame (0).
	var frames []*image.RGBA
	for i := 0; i < 6; i++ {
		v := uint8(i * 25)
		frames = append(frames, solidFrame(8, 6, color.RGBA{v, v, v, 255}))
	}

	effLR, err := BuildEffect(EffectConfig{
		Mode:   EffectSlitScan,
		Window: 6,
		Params: map[string]float64{"direction": SlitLeftToRight, "slices": 0},
	})
	if err != nil {
		t.Fatalf("BuildEffect slit_scan: %v", err)
	}
	outLR := runEffect(t, effLR, frames)
	last := outLR[5]
	if last.RGBAAt(0, 0).R != 125 || last.RGBAAt(7, 0).R != 0 {
		t.Fatalf("Left->Right edges got left=%d right=%d, want 125 and 0", last.RGBAAt(0, 0).R, last.RGBAAt(7, 0).R)
	}
	// Monotonic gradient across X.
	for x := 1; x < 8; x++ {
		if last.RGBAAt(x, 0).R > last.RGBAAt(x-1, 0).R {
			t.Fatalf("Left->Right non-monotonic at x=%d: %d > %d", x, last.RGBAAt(x, 0).R, last.RGBAAt(x-1, 0).R)
		}
	}

	// Verify Radial and Discrete Slices run cleanly and stay within memory budget even for large span at 12MP.
	effRad, err := BuildEffect(EffectConfig{
		Mode:   EffectSlitScan,
		Window: 120,
		Params: map[string]float64{"direction": SlitRadial, "slices": 12},
	})
	if err != nil {
		t.Fatalf("BuildEffect radial: %v", err)
	}
	outRad := runEffect(t, effRad, frames)
	if len(outRad) != 6 {
		t.Fatalf("radial frame count = %d, want 6", len(outRad))
	}
	if est := effRad.EstimateMemoryBytes(4000, 3000); est > 500<<20 {
		t.Fatalf("12-slice slit_scan at 12MP estimated %d bytes, expected <= 500 MB", est)
	}
}

func TestChronoEchoLeavesMovingClones(t *testing.T) {
	// Steady bright sky (220), dark hiker (20) walks from x=0 -> x=7 across frames.
	var frames []*image.RGBA
	for i := 0; i < 8; i++ {
		f := solidFrame(8, 4, color.RGBA{220, 220, 220, 255})
		f.SetRGBA(i, 2, color.RGBA{20, 20, 20, 255})
		frames = append(frames, f)
	}

	eff, err := BuildEffect(EffectConfig{
		Mode:   EffectChronoEcho,
		Window: 2, // spacing = 2
		Params: map[string]float64{"echo_count": 3, "sensitivity": ChronoBalanced},
	})
	if err != nil {
		t.Fatalf("BuildEffect chrono_echo: %v", err)
	}
	out := runEffect(t, eff, frames)
	last := out[7]

	// Live hiker at (7,2) must be sharp dark (~20).
	if v := last.RGBAAt(7, 2).R; v > 30 {
		t.Fatalf("live subject (7,2) = %d, want ~20", v)
	}
	// Trailing echo at x=5 (t-2) and x=3 (t-4) must be visibly darkened ghosts (< 200),
	// with nearer echo darker than older echo.
	e1 := last.RGBAAt(5, 2).R
	e2 := last.RGBAAt(3, 2).R
	if e1 >= 190 || e2 >= 210 {
		t.Fatalf("expected visible ghost clones at x=5 (%d) and x=3 (%d)", e1, e2)
	}
	if e1 >= e2 {
		t.Fatalf("expected nearer clone (x=5: %d) stronger than older clone (x=3: %d)", e1, e2)
	}
	// Untouched sky pixel must stay 220.
	if v := last.RGBAAt(0, 0).R; v != 220 {
		t.Fatalf("static sky pixel = %d, want 220", v)
	}
}

func TestMotionGlowHighlightsMovementOnly(t *testing.T) {
	f0 := solidFrame(4, 4, color.RGBA{60, 60, 60, 255})
	f1 := solidFrame(4, 4, color.RGBA{60, 60, 60, 255})
	f1.SetRGBA(1, 1, color.RGBA{220, 220, 220, 255}) // strong motion at (1,1)
	f2 := solidFrame(4, 4, color.RGBA{60, 60, 60, 255})

	eff, err := BuildEffect(EffectConfig{
		Mode:   EffectMotionGlow,
		Window: 20,
		Params: map[string]float64{"palette": PaletteArcticCyan, "backdrop": BackdropDark},
	})
	if err != nil {
		t.Fatalf("BuildEffect motion_glow: %v", err)
	}
	out := runEffect(t, eff, []*image.RGBA{f0, f1, f2})

	// Static pixel on Dark Canvas must stay dark slate (14,19,28).
	if got := out[1].RGBAAt(3, 3); got != (color.RGBA{14, 19, 28, 255}) {
		t.Fatalf("static dark-canvas pixel = %v, want {14 19 28 255}", got)
	}
	// Moving pixel (1,1) must glow bright Arctic Cyan (high B and G!).
	glow := out[1].RGBAAt(1, 1)
	if glow.B < 180 || glow.G < 120 {
		t.Fatalf("moving pixel did not glow cyan: got %v", glow)
	}
	// Glow persists on frame 2 after motion stops.
	if out[2].RGBAAt(1, 1).B < 140 {
		t.Fatalf("glow did not persist on frame 2: got %v", out[2].RGBAAt(1, 1))
	}
	// Strictly O(1) lightweight RAM (60 MB at 12MP).
	if est := eff.EstimateMemoryBytes(4000, 3000); est != 4000*3000*5 {
		t.Fatalf("motion_glow RAM estimate = %d, want %d", est, 4000*3000*5)
	}
}
