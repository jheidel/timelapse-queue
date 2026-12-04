package process

import (
	"context"
	"fmt"
	"image"
	"math"

	log "github.com/sirupsen/logrus"
)

// Canonical stacking and temporal effect mode identifiers.
const (
	EffectLighten       = "lighten"
	EffectDarken        = "darken"
	EffectLumaLighten   = "luma_lighten"
	EffectLumaDarken    = "luma_darken"
	EffectCometLighten  = "comet_lighten"
	EffectCometDarken   = "comet_darken"
	EffectMotionBlurEMA = "motion_blur_ema"
	EffectMotionBlurAvg = "motion_blur_avg"
	EffectCrowdEraser   = "crowd_eraser"
)

// Falloff curve presets for Comet Trails (EffectParams["falloff"]).
const (
	CometFalloffSmooth   = 0 // Exponential ease-out to ~4% over Trail Length
	CometFalloffLinear   = 1 // Constant linear fade over Trail Length
	CometFalloffLongTail = 2 // Gentle exponential tail (~14% remaining at Trail Length)
)

// Persistence presets for Crowd & Traffic Eraser (EffectParams["persistence"]).
const (
	EraserFast     = 1 // Quick adaptation (~4 levels/frame) for light/brief motion
	EraserBalanced = 2 // Balanced (~2 levels/frame) for hikers, cars, birds
	EraserStrong   = 3 // Strong (~1 level/frame) for heavier foot/road traffic
)

// EffectConfig configures a temporal stacking effect stage.
type EffectConfig struct {
	Mode   string
	Window int
	Skip   int
	Params map[string]float64
}

// TemporalEffect transforms a stream of cropped/resized RGBA frames with
// bounded memory and cancellation support.
type TemporalEffect interface {
	Process(ctx context.Context, in <-chan *image.RGBA, errc chan error) (<-chan *image.RGBA, chan error)
	// ExtraOutputFrames returns additional drain frames emitted after the final
	// input frame so progress calculation remains accurate.
	ExtraOutputFrames(inputFrames int) int
	// EstimateMemoryBytes returns approximate peak working-set RAM in bytes for
	// frames of size width x height.
	EstimateMemoryBytes(width, height int) int64
}

// IsValidEffectMode reports whether mode is a recognized stacking effect.
func IsValidEffectMode(mode string) bool {
	switch mode {
	case EffectLighten, EffectDarken,
		EffectLumaLighten, EffectLumaDarken,
		EffectCometLighten, EffectCometDarken,
		EffectMotionBlurEMA, EffectMotionBlurAvg,
		EffectCrowdEraser,
		EffectAdditiveGlow, EffectChromaticEcho,
		EffectSlitScan, EffectChronoEcho, EffectMotionGlow:
		return true
	default:
		return false
	}
}

// UsesWindowQueue reports whether the mode uses classic Stacker overlap/skip
// semantics (including Stack All when Window == 0 and trailing drain frames).
func UsesWindowQueue(mode string) bool {
	switch mode {
	case EffectLighten, EffectDarken, EffectLumaLighten, EffectLumaDarken:
		return true
	default:
		return false
	}
}

// BuildEffect validates cfg and constructs the matching TemporalEffect.
func BuildEffect(cfg EffectConfig) (TemporalEffect, error) {
	mode := cfg.Mode
	if mode == "" {
		mode = EffectLighten
	}
	if !IsValidEffectMode(mode) {
		return nil, fmt.Errorf("invalid stack mode %q", mode)
	}

	switch mode {
	case EffectLighten:
		return &stackerEffect{stacker: Stacker{Overlap: cfg.Window, Skip: cfg.Skip, Merger: &Lighten{}}}, nil
	case EffectDarken:
		return &stackerEffect{stacker: Stacker{Overlap: cfg.Window, Skip: cfg.Skip, Merger: &Darken{}}}, nil
	case EffectLumaLighten:
		return &stackerEffect{stacker: Stacker{Overlap: cfg.Window, Skip: cfg.Skip, Merger: &LumaLighten{}}}, nil
	case EffectLumaDarken:
		return &stackerEffect{stacker: Stacker{Overlap: cfg.Window, Skip: cfg.Skip, Merger: &LumaDarken{}}}, nil
	case EffectCometLighten:
		w := cfg.Window
		if w < 2 {
			w = 60
		}
		return &CometEffect{
			TrailLength: w,
			Darken:      false,
			Falloff:     int(math.Round(cfg.Params["falloff"])),
		}, nil
	case EffectCometDarken:
		w := cfg.Window
		if w < 2 {
			w = 60
		}
		return &CometEffect{
			TrailLength: w,
			Darken:      true,
			Falloff:     int(math.Round(cfg.Params["falloff"])),
		}, nil
	case EffectMotionBlurEMA:
		w := cfg.Window
		if w < 2 {
			w = 12
		}
		return &MotionBlurEMAEffect{Window: w}, nil
	case EffectMotionBlurAvg:
		w := cfg.Window
		if w < 2 {
			w = 12
		}
		return &MotionBlurAvgEffect{Window: w}, nil
	case EffectCrowdEraser:
		p := int(math.Round(cfg.Params["persistence"]))
		if p < EraserFast || p > EraserStrong {
			p = EraserBalanced
		}
		return &CrowdEraserEffect{Persistence: p}, nil
	case EffectAdditiveGlow:
		w := cfg.Window
		if w < 2 {
			w = 45
		}
		intensity := int(math.Round(cfg.Params["intensity"]))
		if intensity < GlowSubtle || intensity > GlowVivid {
			intensity = GlowBalanced
		}
		return &AdditiveGlowEffect{TrailLength: w, Intensity: intensity}, nil
	case EffectChromaticEcho:
		off := cfg.Window
		if off < 1 {
			off = 8
		}
		return &ChromaticEchoEffect{Offset: off}, nil
	case EffectSlitScan:
		span := cfg.Window
		if span < 2 {
			span = 60
		}
		dir := int(math.Round(cfg.Params["direction"]))
		if dir < SlitLeftToRight || dir > SlitRadial {
			dir = SlitLeftToRight
		}
		slices := int(math.Round(cfg.Params["slices"]))
		if slices < 0 {
			slices = 0
		}
		return &SlitScanEffect{Span: span, Direction: dir, Slices: slices}, nil
	case EffectChronoEcho:
		sp := cfg.Window
		if sp < 2 {
			sp = 12
		}
		count := int(math.Round(cfg.Params["echo_count"]))
		if count < 2 || count > 7 {
			count = 5
		}
		sens := int(math.Round(cfg.Params["sensitivity"]))
		if sens < ChronoSubtle || sens > ChronoHigh {
			sens = ChronoBalanced
		}
		return &ChronoEchoEffect{Spacing: sp, EchoCount: count, Sensitivity: sens}, nil
	case EffectMotionGlow:
		w := cfg.Window
		if w < 2 {
			w = 35
		}
		pal := int(math.Round(cfg.Params["palette"]))
		if pal < PaletteSolarGold || pal > PaletteEmber {
			pal = PaletteSolarGold
		}
		bd := int(math.Round(cfg.Params["backdrop"]))
		if bd < BackdropMoody || bd > BackdropDark {
			bd = BackdropMoody
		}
		return &MotionGlowEffect{Persistence: w, Palette: pal, Backdrop: bd}, nil
	default:
		return nil, fmt.Errorf("invalid stack mode %q", mode)
	}
}

// ---------------------------------------------------------------------------
// Adapter for classic WindowQueue-backed Stacker (Lighten, Darken, Luma*)
// ---------------------------------------------------------------------------

type stackerEffect struct {
	stacker Stacker
}

func (e *stackerEffect) Process(ctx context.Context, in <-chan *image.RGBA, errc chan error) (<-chan *image.RGBA, chan error) {
	return e.stacker.Process(ctx, in, errc)
}

func (e *stackerEffect) ExtraOutputFrames(inputFrames int) int {
	if e.stacker.Overlap <= 0 || inputFrames <= 1 {
		return 0
	}
	if e.stacker.Overlap >= inputFrames {
		return inputFrames - 1
	}
	return e.stacker.Overlap - 1
}

func (e *stackerEffect) EstimateMemoryBytes(width, height int) int64 {
	frameRGB := int64(width) * int64(height) * 3
	if e.stacker.Overlap <= 0 {
		// Stack All keeps a single RGB24 history accumulator.
		return frameRGB
	}
	skip := e.stacker.Skip
	if skip < 1 {
		skip = 1
	}
	retained := (e.stacker.Overlap+skip-1)/skip + 2
	return int64(retained) * frameRGB
}

// ---------------------------------------------------------------------------
// True-Color Luminance Lighten & Darken (plugs directly into WindowQueue)
// ---------------------------------------------------------------------------

func rgbLuma(r, g, b byte) int {
	// Fast integer perceptual Rec.709 luminance (54 + 183 + 19 = 256).
	return 54*int(r) + 183*int(g) + 19*int(b)
}

// LumaLighten selects the entire RGB pixel from whichever frame has higher
// perceptual luminance, avoiding per-channel color fringing on trails.
type LumaLighten struct{}

func (l *LumaLighten) Blend(img1, img2 *image.RGBA) *image.RGBA {
	w, h := img1.Rect.Dx(), img1.Rect.Dy()
	m := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		r1 := img1.Pix[y*img1.Stride : y*img1.Stride+w*4]
		r2 := img2.Pix[y*img2.Stride : y*img2.Stride+w*4]
		rm := m.Pix[y*m.Stride : y*m.Stride+w*4]
		for i := 0; i < len(rm); i += 4 {
			if rgbLuma(r1[i], r1[i+1], r1[i+2]) >= rgbLuma(r2[i], r2[i+1], r2[i+2]) {
				rm[i], rm[i+1], rm[i+2], rm[i+3] = r1[i], r1[i+1], r1[i+2], 255
			} else {
				rm[i], rm[i+1], rm[i+2], rm[i+3] = r2[i], r2[i+1], r2[i+2], 255
			}
		}
	}
	return m
}

func (l *LumaLighten) blendInPlace(dst, src []byte) {
	if len(dst) == 0 {
		return
	}
	_ = src[len(dst)-1]
	for i := 0; i < len(dst); i += 3 {
		if rgbLuma(src[i], src[i+1], src[i+2]) > rgbLuma(dst[i], dst[i+1], dst[i+2]) {
			dst[i], dst[i+1], dst[i+2] = src[i], src[i+1], src[i+2]
		}
	}
}

func (l *LumaLighten) blendRGB(dst, a, b []byte) {
	if len(dst) == 0 {
		return
	}
	_ = a[len(dst)-1]
	_ = b[len(dst)-1]
	for i := 0; i < len(dst); i += 3 {
		if rgbLuma(a[i], a[i+1], a[i+2]) >= rgbLuma(b[i], b[i+1], b[i+2]) {
			dst[i], dst[i+1], dst[i+2] = a[i], a[i+1], a[i+2]
		} else {
			dst[i], dst[i+1], dst[i+2] = b[i], b[i+1], b[i+2]
		}
	}
}

func (l *LumaLighten) blendRGBToRGBA(dstRGBA, aRGB, bRGB []byte) {
	if len(aRGB) == 0 {
		return
	}
	_ = aRGB[len(aRGB)-1]
	_ = bRGB[len(aRGB)-1]
	_ = dstRGBA[(len(aRGB)/3)*4-1]
	di := 0
	for si := 0; si < len(aRGB); si += 3 {
		if rgbLuma(aRGB[si], aRGB[si+1], aRGB[si+2]) >= rgbLuma(bRGB[si], bRGB[si+1], bRGB[si+2]) {
			dstRGBA[di], dstRGBA[di+1], dstRGBA[di+2], dstRGBA[di+3] = aRGB[si], aRGB[si+1], aRGB[si+2], 255
		} else {
			dstRGBA[di], dstRGBA[di+1], dstRGBA[di+2], dstRGBA[di+3] = bRGB[si], bRGB[si+1], bRGB[si+2], 255
		}
		di += 4
	}
}

func (l *LumaLighten) blendRGBAIntoRGB(dstRGB []byte, src *image.RGBA) {
	w, h := src.Rect.Dx(), src.Rect.Dy()
	if w == 0 || h == 0 {
		return
	}
	_ = dstRGB[w*h*3-1]
	di := 0
	for y := 0; y < h; y++ {
		row := src.Pix[y*src.Stride : y*src.Stride+w*4]
		for si := 0; si < len(row); si += 4 {
			if rgbLuma(row[si], row[si+1], row[si+2]) > rgbLuma(dstRGB[di], dstRGB[di+1], dstRGB[di+2]) {
				dstRGB[di], dstRGB[di+1], dstRGB[di+2] = row[si], row[si+1], row[si+2]
			}
			di += 3
		}
	}
}

func (l *LumaLighten) blendRGBAIntoRGBA(dst, src *image.RGBA) {
	w, h := src.Rect.Dx(), src.Rect.Dy()
	for y := 0; y < h; y++ {
		srow := src.Pix[y*src.Stride : y*src.Stride+w*4]
		drow := dst.Pix[y*dst.Stride : y*dst.Stride+w*4]
		for i := 0; i < len(drow); i += 4 {
			if rgbLuma(srow[i], srow[i+1], srow[i+2]) > rgbLuma(drow[i], drow[i+1], drow[i+2]) {
				drow[i], drow[i+1], drow[i+2] = srow[i], srow[i+1], srow[i+2]
			}
		}
	}
}

// LumaDarken selects the entire RGB pixel from whichever frame has lower
// perceptual luminance.
type LumaDarken struct{}

func (d *LumaDarken) Blend(img1, img2 *image.RGBA) *image.RGBA {
	w, h := img1.Rect.Dx(), img1.Rect.Dy()
	m := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		r1 := img1.Pix[y*img1.Stride : y*img1.Stride+w*4]
		r2 := img2.Pix[y*img2.Stride : y*img2.Stride+w*4]
		rm := m.Pix[y*m.Stride : y*m.Stride+w*4]
		for i := 0; i < len(rm); i += 4 {
			if rgbLuma(r1[i], r1[i+1], r1[i+2]) <= rgbLuma(r2[i], r2[i+1], r2[i+2]) {
				rm[i], rm[i+1], rm[i+2], rm[i+3] = r1[i], r1[i+1], r1[i+2], 255
			} else {
				rm[i], rm[i+1], rm[i+2], rm[i+3] = r2[i], r2[i+1], r2[i+2], 255
			}
		}
	}
	return m
}

func (d *LumaDarken) blendInPlace(dst, src []byte) {
	if len(dst) == 0 {
		return
	}
	_ = src[len(dst)-1]
	for i := 0; i < len(dst); i += 3 {
		if rgbLuma(src[i], src[i+1], src[i+2]) < rgbLuma(dst[i], dst[i+1], dst[i+2]) {
			dst[i], dst[i+1], dst[i+2] = src[i], src[i+1], src[i+2]
		}
	}
}

func (d *LumaDarken) blendRGB(dst, a, b []byte) {
	if len(dst) == 0 {
		return
	}
	_ = a[len(dst)-1]
	_ = b[len(dst)-1]
	for i := 0; i < len(dst); i += 3 {
		if rgbLuma(a[i], a[i+1], a[i+2]) <= rgbLuma(b[i], b[i+1], b[i+2]) {
			dst[i], dst[i+1], dst[i+2] = a[i], a[i+1], a[i+2]
		} else {
			dst[i], dst[i+1], dst[i+2] = b[i], b[i+1], b[i+2]
		}
	}
}

func (d *LumaDarken) blendRGBToRGBA(dstRGBA, aRGB, bRGB []byte) {
	if len(aRGB) == 0 {
		return
	}
	_ = aRGB[len(aRGB)-1]
	_ = bRGB[len(aRGB)-1]
	_ = dstRGBA[(len(aRGB)/3)*4-1]
	di := 0
	for si := 0; si < len(aRGB); si += 3 {
		if rgbLuma(aRGB[si], aRGB[si+1], aRGB[si+2]) <= rgbLuma(bRGB[si], bRGB[si+1], bRGB[si+2]) {
			dstRGBA[di], dstRGBA[di+1], dstRGBA[di+2], dstRGBA[di+3] = aRGB[si], aRGB[si+1], aRGB[si+2], 255
		} else {
			dstRGBA[di], dstRGBA[di+1], dstRGBA[di+2], dstRGBA[di+3] = bRGB[si], bRGB[si+1], bRGB[si+2], 255
		}
		di += 4
	}
}

func (d *LumaDarken) blendRGBAIntoRGB(dstRGB []byte, src *image.RGBA) {
	w, h := src.Rect.Dx(), src.Rect.Dy()
	if w == 0 || h == 0 {
		return
	}
	_ = dstRGB[w*h*3-1]
	di := 0
	for y := 0; y < h; y++ {
		row := src.Pix[y*src.Stride : y*src.Stride+w*4]
		for si := 0; si < len(row); si += 4 {
			if rgbLuma(row[si], row[si+1], row[si+2]) < rgbLuma(dstRGB[di], dstRGB[di+1], dstRGB[di+2]) {
				dstRGB[di], dstRGB[di+1], dstRGB[di+2] = row[si], row[si+1], row[si+2]
			}
			di += 3
		}
	}
}

func (d *LumaDarken) blendRGBAIntoRGBA(dst, src *image.RGBA) {
	w, h := src.Rect.Dx(), src.Rect.Dy()
	for y := 0; y < h; y++ {
		srow := src.Pix[y*src.Stride : y*src.Stride+w*4]
		drow := dst.Pix[y*dst.Stride : y*dst.Stride+w*4]
		for i := 0; i < len(drow); i += 4 {
			if rgbLuma(srow[i], srow[i+1], srow[i+2]) < rgbLuma(drow[i], drow[i+1], drow[i+2]) {
				drow[i], drow[i+1], drow[i+2] = srow[i], srow[i+1], srow[i+2]
			}
		}
	}
}

// ---------------------------------------------------------------------------
// Comet Trails (O(1) RAM fixed-point decay accumulator — Lighten & Darken)
// ---------------------------------------------------------------------------

// CometEffect blends frames using a decaying fixed-point uint16 accumulator so
// bright (or dark) moving objects leave smooth, tapering tails while static
// scenery stays continuously refreshed by the live frame.
type CometEffect struct {
	TrailLength int
	Darken      bool
	Falloff     int
}

func (e *CometEffect) ExtraOutputFrames(_ int) int { return 0 }

func (e *CometEffect) EstimateMemoryBytes(width, height int) int64 {
	// Single fixed-point uint16 RGB buffer (6 bytes/px).
	return int64(width) * int64(height) * 6
}

func (e *CometEffect) decayParams() (linear bool, decayQ16 uint32, stepQ8 uint32) {
	n := float64(e.TrailLength)
	if n < 2 {
		n = 2
	}
	if e.Falloff == CometFalloffLinear {
		step := uint32(math.Round(65280.0 / n))
		if step < 1 {
			step = 1
		}
		return true, 0, step
	}
	target := 0.04 // Smooth fade to ~4% after TrailLength frames
	if e.Falloff == CometFalloffLongTail {
		target = 0.14
	}
	alpha := math.Pow(target, 1.0/n)
	q16 := uint32(math.Round(alpha * 65536.0))
	if q16 > 65535 {
		q16 = 65535
	}
	return false, q16, 0
}

func (e *CometEffect) Process(ctx context.Context, in <-chan *image.RGBA, errc chan error) (<-chan *image.RGBA, chan error) {
	outc := make(chan *image.RGBA)
	go func() {
		defer close(outc)
		linear, decayQ16, stepQ8 := e.decayParams()
		const maxVal uint32 = 255 << 8

		var acc []uint16
		var w, h int
		for img := range in {
			if ctx.Err() != nil {
				return
			}
			if acc == nil {
				w, h = img.Rect.Dx(), img.Rect.Dy()
				acc = make([]uint16, w*h*3)
				ai := 0
				for y := 0; y < h; y++ {
					row := img.Pix[y*img.Stride : y*img.Stride+w*4]
					for si := 0; si < len(row); si += 4 {
						acc[ai] = uint16(row[si]) << 8
						acc[ai+1] = uint16(row[si+1]) << 8
						acc[ai+2] = uint16(row[si+2]) << 8
						ai += 3
					}
				}
			} else if !e.Darken {
				ai := 0
				for y := 0; y < h; y++ {
					row := img.Pix[y*img.Stride : y*img.Stride+w*4]
					for si := 0; si < len(row); si += 4 {
						for c := 0; c < 3; c++ {
							prev := uint32(acc[ai+c])
							var dec uint32
							if linear {
								if prev > stepQ8 {
									dec = prev - stepQ8
								}
							} else {
								dec = (prev * decayQ16) >> 16
							}
							cur := uint32(row[si+c]) << 8
							if cur > dec {
								acc[ai+c] = uint16(cur)
							} else {
								acc[ai+c] = uint16(dec)
							}
						}
						ai += 3
					}
				}
			} else {
				ai := 0
				for y := 0; y < h; y++ {
					row := img.Pix[y*img.Stride : y*img.Stride+w*4]
					for si := 0; si < len(row); si += 4 {
						for c := 0; c < 3; c++ {
							inv := maxVal - uint32(acc[ai+c])
							var decInv uint32
							if linear {
								if inv > stepQ8 {
									decInv = inv - stepQ8
								}
							} else {
								decInv = (inv * decayQ16) >> 16
							}
							dec := maxVal - decInv
							cur := uint32(row[si+c]) << 8
							if cur < dec {
								acc[ai+c] = uint16(cur)
							} else {
								acc[ai+c] = uint16(dec)
							}
						}
						ai += 3
					}
				}
			}

			out := image.NewRGBA(image.Rect(0, 0, w, h))
			di := 0
			for ai := 0; ai < len(acc); ai += 3 {
				out.Pix[di] = uint8((uint32(acc[ai]) + 128) >> 8)
				out.Pix[di+1] = uint8((uint32(acc[ai+1]) + 128) >> 8)
				out.Pix[di+2] = uint8((uint32(acc[ai+2]) + 128) >> 8)
				out.Pix[di+3] = 255
				di += 4
			}

			select {
			case <-ctx.Done():
				return
			case outc <- out:
			}
		}
		log.Infof("comet effect done")
	}()
	return outc, errc
}

// ---------------------------------------------------------------------------
// Virtual ND Filter / Motion Blur — Smooth EMA (O(1) RAM, Linear Light)
// ---------------------------------------------------------------------------

// MotionBlurEMAEffect applies a linear-light exponential moving average across
// consecutive frames, producing silky long-exposure motion blur in O(1) memory.
type MotionBlurEMAEffect struct {
	Window int
}

func (e *MotionBlurEMAEffect) ExtraOutputFrames(_ int) int { return 0 }

func (e *MotionBlurEMAEffect) EstimateMemoryBytes(width, height int) int64 {
	// Single uint32 linear RGB accumulator (12 bytes/px).
	return int64(width) * int64(height) * 12
}

func (e *MotionBlurEMAEffect) Process(ctx context.Context, in <-chan *image.RGBA, errc chan error) (<-chan *image.RGBA, chan error) {
	outc := make(chan *image.RGBA)
	go func() {
		defer close(outc)
		n := float64(e.Window)
		if n < 2 {
			n = 2
		}
		// Standard EMA alpha = 2 / (N + 1) matching effective shutter length N.
		alpha := 2.0 / (n + 1.0)
		alphaQ16 := int64(math.Round(alpha * 65536.0))
		if alphaQ16 < 1 {
			alphaQ16 = 1
		}
		if alphaQ16 > 65536 {
			alphaQ16 = 65536
		}

		// Store linear values scaled by 256 (range 0 .. 65535<<8) for smooth tail convergence.
		var acc []uint32
		var w, h int
		for img := range in {
			if ctx.Err() != nil {
				return
			}
			if acc == nil {
				w, h = img.Rect.Dx(), img.Rect.Dy()
				acc = make([]uint32, w*h*3)
				ai := 0
				for y := 0; y < h; y++ {
					row := img.Pix[y*img.Stride : y*img.Stride+w*4]
					for si := 0; si < len(row); si += 4 {
						acc[ai] = uint32(sRGBToLin16[row[si]]) << 8
						acc[ai+1] = uint32(sRGBToLin16[row[si+1]]) << 8
						acc[ai+2] = uint32(sRGBToLin16[row[si+2]]) << 8
						ai += 3
					}
				}
			} else {
				ai := 0
				for y := 0; y < h; y++ {
					row := img.Pix[y*img.Stride : y*img.Stride+w*4]
					for si := 0; si < len(row); si += 4 {
						for c := 0; c < 3; c++ {
							cur := int64(uint32(sRGBToLin16[row[si+c]]) << 8)
							prev := int64(acc[ai+c])
							next := prev + (((cur - prev) * alphaQ16) >> 16)
							if next < 0 {
								next = 0
							} else if next > 65535<<8 {
								next = 65535 << 8
							}
							acc[ai+c] = uint32(next)
						}
						ai += 3
					}
				}
			}

			out := image.NewRGBA(image.Rect(0, 0, w, h))
			di := 0
			for ai := 0; ai < len(acc); ai += 3 {
				out.Pix[di] = linear16ToSRGB((acc[ai] + 128) >> 8)
				out.Pix[di+1] = linear16ToSRGB((acc[ai+1] + 128) >> 8)
				out.Pix[di+2] = linear16ToSRGB((acc[ai+2] + 128) >> 8)
				out.Pix[di+3] = 255
				di += 4
			}

			select {
			case <-ctx.Done():
				return
			case outc <- out:
			}
		}
		log.Infof("motion blur EMA done")
	}()
	return outc, errc
}

// ---------------------------------------------------------------------------
// Virtual ND Filter / Motion Blur — Exact Running-Sum Window (Linear Light)
// ---------------------------------------------------------------------------

// MotionBlurAvgEffect computes an exact linear-light arithmetic mean over the
// most recent Window frames in O(1) operations per frame using a ring buffer
// plus a running uint32 sum buffer.
type MotionBlurAvgEffect struct {
	Window int
}

func (e *MotionBlurAvgEffect) ExtraOutputFrames(_ int) int { return 0 }

func (e *MotionBlurAvgEffect) EstimateMemoryBytes(width, height int) int64 {
	w := e.Window
	if w < 2 {
		w = 2
	}
	// w RGB24 ring buffers (3 bytes/px each) + 1 uint32 linear sum buffer (12 bytes/px).
	return int64(width) * int64(height) * int64(w*3+12)
}

func (e *MotionBlurAvgEffect) Process(ctx context.Context, in <-chan *image.RGBA, errc chan error) (<-chan *image.RGBA, chan error) {
	outc := make(chan *image.RGBA)
	go func() {
		defer close(outc)
		win := e.Window
		if win < 2 {
			win = 2
		}

		var ring [][]byte
		var sums []uint32
		var w, h int
		head := 0
		count := 0

		for img := range in {
			if ctx.Err() != nil {
				return
			}
			if sums == nil {
				w, h = img.Rect.Dx(), img.Rect.Dy()
				sums = make([]uint32, w*h*3)
				ring = make([][]byte, win)
			}

			if count < win {
				buf := make([]byte, w*h*3)
				packRGB(buf, img)
				ring[head] = buf
				for i, v := range buf {
					sums[i] += uint32(sRGBToLin16[v])
				}
				count++
			} else {
				old := ring[head]
				ai := 0
				for y := 0; y < h; y++ {
					row := img.Pix[y*img.Stride : y*img.Stride+w*4]
					for si := 0; si < len(row); si += 4 {
						for c := 0; c < 3; c++ {
							nv := row[si+c]
							ov := old[ai+c]
							old[ai+c] = nv
							sums[ai+c] = sums[ai+c] + uint32(sRGBToLin16[nv]) - uint32(sRGBToLin16[ov])
						}
						ai += 3
					}
				}
			}
			head = (head + 1) % win

			out := image.NewRGBA(image.Rect(0, 0, w, h))
			c32 := uint32(count)
			half := c32 >> 1
			di := 0
			for ai := 0; ai < len(sums); ai += 3 {
				out.Pix[di] = linear16ToSRGB((sums[ai] + half) / c32)
				out.Pix[di+1] = linear16ToSRGB((sums[ai+1] + half) / c32)
				out.Pix[di+2] = linear16ToSRGB((sums[ai+2] + half) / c32)
				out.Pix[di+3] = 255
				di += 4
			}

			select {
			case <-ctx.Done():
				return
			case outc <- out:
			}
		}
		log.Infof("motion blur avg done")
	}()
	return outc, errc
}

// ---------------------------------------------------------------------------
// Crowd & Traffic Eraser — Adaptive Streaming Median (O(1) RAM)
// ---------------------------------------------------------------------------

// CrowdEraserEffect suppresses transient moving objects (hikers, cars, birds,
// airplanes) using an O(1)-memory fixed-point stochastic temporal median that
// tracks gradual lighting shifts while rejecting brief pixel outliers.
type CrowdEraserEffect struct {
	Persistence int // EraserFast (1), EraserBalanced (2), EraserStrong (3)
}

func (e *CrowdEraserEffect) ExtraOutputFrames(_ int) int { return 0 }

func (e *CrowdEraserEffect) EstimateMemoryBytes(width, height int) int64 {
	// Single fixed-point uint16 RGB median buffer (6 bytes/px).
	return int64(width) * int64(height) * 6
}

func (e *CrowdEraserEffect) stepQ8() uint32 {
	switch e.Persistence {
	case EraserFast:
		return 4 << 8 // ~4 sRGB levels/frame
	case EraserStrong:
		return 1 << 8 // ~1 sRGB level/frame
	default:
		return 2 << 8 // ~2 sRGB levels/frame (balanced)
	}
}

func (e *CrowdEraserEffect) Process(ctx context.Context, in <-chan *image.RGBA, errc chan error) (<-chan *image.RGBA, chan error) {
	outc := make(chan *image.RGBA)
	go func() {
		defer close(outc)
		step := e.stepQ8()
		var med []uint16
		var w, h int

		for img := range in {
			if ctx.Err() != nil {
				return
			}
			if med == nil {
				w, h = img.Rect.Dx(), img.Rect.Dy()
				med = make([]uint16, w*h*3)
				ai := 0
				for y := 0; y < h; y++ {
					row := img.Pix[y*img.Stride : y*img.Stride+w*4]
					for si := 0; si < len(row); si += 4 {
						med[ai] = uint16(row[si]) << 8
						med[ai+1] = uint16(row[si+1]) << 8
						med[ai+2] = uint16(row[si+2]) << 8
						ai += 3
					}
				}
			} else {
				ai := 0
				for y := 0; y < h; y++ {
					row := img.Pix[y*img.Stride : y*img.Stride+w*4]
					for si := 0; si < len(row); si += 4 {
						for c := 0; c < 3; c++ {
							cur := uint32(row[si+c]) << 8
							m := uint32(med[ai+c])
							if cur > m+step {
								med[ai+c] = uint16(m + step)
							} else if cur+step < m {
								med[ai+c] = uint16(m - step)
							} else {
								med[ai+c] = uint16(cur)
							}
						}
						ai += 3
					}
				}
			}

			out := image.NewRGBA(image.Rect(0, 0, w, h))
			di := 0
			for ai := 0; ai < len(med); ai += 3 {
				out.Pix[di] = uint8((uint32(med[ai]) + 128) >> 8)
				out.Pix[di+1] = uint8((uint32(med[ai+1]) + 128) >> 8)
				out.Pix[di+2] = uint8((uint32(med[ai+2]) + 128) >> 8)
				out.Pix[di+3] = 255
				di += 4
			}

			select {
			case <-ctx.Done():
				return
			case outc <- out:
			}
		}
		log.Infof("crowd eraser done")
	}()
	return outc, errc
}
