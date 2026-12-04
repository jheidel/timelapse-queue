package process

import (
	"context"
	"image"
	"math"

	log "github.com/sirupsen/logrus"
)

// Phase 2 optical & creative stacking effect mode identifiers.
const (
	EffectAdditiveGlow  = "additive_glow"
	EffectChromaticEcho = "chromatic_echo"
	EffectSlitScan      = "slit_scan"
	EffectChronoEcho    = "chrono_echo"
	EffectMotionGlow    = "motion_glow"
)

// Optical Light Glow intensity presets (EffectParams["intensity"]).
const (
	GlowSubtle   = 1
	GlowBalanced = 2
	GlowVivid    = 3
)

// Slit-Scan wave direction presets (EffectParams["direction"]).
const (
	SlitLeftToRight = 0
	SlitRightToLeft = 1
	SlitTopToBottom = 2
	SlitDiagonal    = 3
	SlitRadial      = 4
)

// Motion Glow palette presets (EffectParams["palette"]).
const (
	PaletteSolarGold  = 0
	PaletteArcticCyan = 1
	PaletteEmber      = 2
)

// Motion Glow backdrop presets (EffectParams["backdrop"]).
const (
	BackdropMoody    = 0
	BackdropOriginal = 1
	BackdropDark     = 2
)

// Chronophotography sensitivity presets (EffectParams["sensitivity"]).
const (
	ChronoSubtle   = 1
	ChronoBalanced = 2
	ChronoHigh     = 3
)

const (
	slitScanMaxBufferSlots = 36
	chronoMaxBufferSlots   = 36
)

// Precomputed 256-entry color ramps for Bioluminescent Motion Glow.
var motionGlowPalettes [3][256][3]uint8

func init() {
	type stop struct {
		t       float64
		r, g, b float64
	}
	defs := [3][]stop{
		// 0: Solar Gold
		{
			{0.00, 0, 0, 0},
			{0.25, 110, 40, 6},
			{0.55, 232, 134, 18},
			{0.82, 255, 214, 96},
			{1.00, 255, 252, 232},
		},
		// 1: Arctic Cyan
		{
			{0.00, 0, 0, 0},
			{0.25, 10, 58, 130},
			{0.55, 24, 174, 230},
			{0.82, 128, 236, 255},
			{1.00, 238, 252, 255},
		},
		// 2: Ember
		{
			{0.00, 0, 0, 0},
			{0.25, 124, 14, 24},
			{0.55, 224, 68, 20},
			{0.82, 255, 172, 48},
			{1.00, 255, 245, 204},
		},
	}

	for pIdx, stops := range defs {
		for i := 0; i < 256; i++ {
			t := float64(i) / 255.0
			s0, s1 := stops[0], stops[len(stops)-1]
			for k := 0; k < len(stops)-1; k++ {
				if t >= stops[k].t && t <= stops[k+1].t {
					s0, s1 = stops[k], stops[k+1]
					break
				}
			}
			f := 0.0
			if s1.t > s0.t {
				f = (t - s0.t) / (s1.t - s0.t)
			}
			motionGlowPalettes[pIdx][i] = [3]uint8{
				uint8(math.Round(s0.r + f*(s1.r-s0.r))),
				uint8(math.Round(s0.g + f*(s1.g-s0.g))),
				uint8(math.Round(s0.b + f*(s1.b-s0.b))),
			}
		}
	}
}

func absDiffByte(a, b byte) int {
	if a >= b {
		return int(a - b)
	}
	return int(b - a)
}

// ---------------------------------------------------------------------------
// 1. Optical Light Glow / Soft-Knee Light Painting (O(1) RAM)
// ---------------------------------------------------------------------------

// AdditiveGlowEffect accumulates excess light above a slowly-adapting scene
// baseline in linear RGB and recombines via a soft-knee photographic tone map
// so crossing fireworks, lightning, and traffic trails glow brighter where
// they intersect without washing out the static landscape.
type AdditiveGlowEffect struct {
	TrailLength int
	Intensity   int // GlowSubtle (1), GlowBalanced (2), GlowVivid (3)
}

func (e *AdditiveGlowEffect) ExtraOutputFrames(_ int) int { return 0 }

func (e *AdditiveGlowEffect) EstimateMemoryBytes(width, height int) int64 {
	// Adaptive background (uint16 RGB = 6 B/px) + linear excess energy (uint32 RGB = 12 B/px).
	return int64(width) * int64(height) * 18
}

func (e *AdditiveGlowEffect) Process(ctx context.Context, in <-chan *image.RGBA, errc chan error) (<-chan *image.RGBA, chan error) {
	outc := make(chan *image.RGBA)
	go func() {
		defer close(outc)
		n := float64(e.TrailLength)
		if n < 2 {
			n = 2
		}
		alpha := math.Pow(0.04, 1.0/n)
		decayQ16 := uint32(math.Round(alpha * 65536.0))
		if decayQ16 > 65535 {
			decayQ16 = 65535
		}

		gainQ8 := uint32(140) // ~0.55 balanced
		switch e.Intensity {
		case GlowSubtle:
			gainQ8 = 77 // ~0.30
		case GlowVivid:
			gainQ8 = 230 // ~0.90
		}

		const (
			bgStepQ8   uint32 = 2 << 8
			noiseFloor uint32 = 512       // Ignore tiny sensor grain in 16-bit linear space
			maxEnergy  uint32 = 65535 * 8 // Cap accumulated energy safely
		)

		var bg []uint16
		var glow []uint32
		var w, h int

		for img := range in {
			if ctx.Err() != nil {
				return
			}
			if bg == nil {
				w, h = img.Rect.Dx(), img.Rect.Dy()
				bg = make([]uint16, w*h*3)
				glow = make([]uint32, w*h*3)
				ai := 0
				for y := 0; y < h; y++ {
					row := img.Pix[y*img.Stride : y*img.Stride+w*4]
					for si := 0; si < len(row); si += 4 {
						bg[ai] = uint16(row[si]) << 8
						bg[ai+1] = uint16(row[si+1]) << 8
						bg[ai+2] = uint16(row[si+2]) << 8
						ai += 3
					}
				}
			}

			out := image.NewRGBA(image.Rect(0, 0, w, h))
			ai := 0
			di := 0
			for y := 0; y < h; y++ {
				row := img.Pix[y*img.Stride : y*img.Stride+w*4]
				for si := 0; si < len(row); si += 4 {
					for c := 0; c < 3; c++ {
						curB := row[si+c]
						curQ8 := uint32(curB) << 8
						m := uint32(bg[ai+c])
						if curQ8 > m+bgStepQ8 {
							m += bgStepQ8
						} else if curQ8+bgStepQ8 < m {
							m -= bgStepQ8
						} else {
							m = curQ8
						}
						bg[ai+c] = uint16(m)

						curLin := uint32(sRGBToLin16[curB])
						bgLin := uint32(sRGBToLin16[(m+128)>>8])
						var excess uint32
						if curLin > bgLin+noiseFloor {
							excess = curLin - bgLin - noiseFloor
						}

						// Decay prior trailing energy and bloom it smoothly into the
						// remaining headroom above curLin (so overlapping trails add
						// brightness naturally without blowing out on a single flash).
						decayed := uint32((uint64(glow[ai+c]) * uint64(decayQ16)) >> 16)
						outLin := curLin
						if decayed > 0 && curLin < 65535 {
							headroom := uint64(65535 - curLin)
							bloom := uint32((headroom * uint64(decayed)) / (headroom + uint64(decayed)))
							outLin = curLin + bloom
						}
						out.Pix[di+c] = linear16ToSRGB(outLin)

						nextEnergy := decayed + ((excess * gainQ8) >> 8)
						if nextEnergy > maxEnergy {
							nextEnergy = maxEnergy
						}
						glow[ai+c] = nextEnergy
					}
					out.Pix[di+3] = 255
					ai += 3
					di += 4
				}
			}

			select {
			case <-ctx.Done():
				return
			case outc <- out:
			}
		}
		log.Infof("additive glow effect done")
	}()
	return outc, errc
}

// ---------------------------------------------------------------------------
// 2. Chromatic Time-Echo / Harris Prism (Small Ring Buffer)
// ---------------------------------------------------------------------------

// ChromaticEchoEffect composites Red from frame t, Green from frame t-Offset,
// and Blue from frame t-2*Offset. Static scenery stays natural crisp color
// while moving clouds, water, snow, and people separate into vivid rainbow
// prism trails.
type ChromaticEchoEffect struct {
	Offset int // Frame separation between R, G, and B channels
}

func (e *ChromaticEchoEffect) ExtraOutputFrames(_ int) int { return 0 }

func (e *ChromaticEchoEffect) EstimateMemoryBytes(width, height int) int64 {
	off := e.Offset
	if off < 1 {
		off = 1
	}
	slots := 2*off + 1
	return int64(width) * int64(height) * 3 * int64(slots)
}

func (e *ChromaticEchoEffect) Process(ctx context.Context, in <-chan *image.RGBA, errc chan error) (<-chan *image.RGBA, chan error) {
	outc := make(chan *image.RGBA)
	go func() {
		defer close(outc)
		off := e.Offset
		if off < 1 {
			off = 1
		}
		capSlots := 2*off + 1
		var ring [][]byte
		var w, h int
		frameIdx := 0

		for img := range in {
			if ctx.Err() != nil {
				return
			}
			if ring == nil {
				w, h = img.Rect.Dx(), img.Rect.Dy()
				ring = make([][]byte, capSlots)
			}
			slotR := frameIdx % capSlots
			if ring[slotR] == nil {
				ring[slotR] = make([]byte, w*h*3)
			}
			packRGB(ring[slotR], img)

			idxG := frameIdx - off
			if idxG < 0 {
				idxG = 0
			}
			idxB := frameIdx - 2*off
			if idxB < 0 {
				idxB = 0
			}
			bufR := ring[slotR]
			bufG := ring[idxG%capSlots]
			bufB := ring[idxB%capSlots]

			out := image.NewRGBA(image.Rect(0, 0, w, h))
			di := 0
			for si := 0; si < len(bufR); si += 3 {
				out.Pix[di] = bufR[si]
				out.Pix[di+1] = bufG[si+1]
				out.Pix[di+2] = bufB[si+2]
				out.Pix[di+3] = 255
				di += 4
			}

			frameIdx++
			select {
			case <-ctx.Done():
				return
			case outc <- out:
			}
		}
		log.Infof("chromatic echo effect done")
	}()
	return outc, errc
}

// ---------------------------------------------------------------------------
// 3. Animated Time-Slice / Slit-Scan Wave (Bounded Ring + Precomputed Map)
// ---------------------------------------------------------------------------

// SlitScanEffect maps spatial coordinates (horizontal, vertical, diagonal, or
// concentric radial) to frame timestamps across a sliding time span, creating
// either a continuous living time wave or discrete synchronized photo slices.
type SlitScanEffect struct {
	Span      int // Temporal span in frames across the image
	Direction int // SlitLeftToRight .. SlitRadial
	Slices    int // 0 = smooth continuous wave, or discrete band count (e.g. 12, 24)
}

func (e *SlitScanEffect) ExtraOutputFrames(_ int) int { return 0 }

func (e *SlitScanEffect) bufferLayout() (slots int, stride int) {
	span := e.Span
	if span < 2 {
		span = 2
	}
	if e.Slices >= 2 && e.Slices < slitScanMaxBufferSlots && e.Slices < span {
		slots = e.Slices
	} else if span <= slitScanMaxBufferSlots {
		slots = span
	} else {
		slots = slitScanMaxBufferSlots
	}
	stride = (span + slots - 1) / slots
	if stride < 1 {
		stride = 1
	}
	return slots, stride
}

func (e *SlitScanEffect) EstimateMemoryBytes(width, height int) int64 {
	slots, _ := e.bufferLayout()
	// slots RGB24 frames + 2 bytes/px delay LUT + 1 byte/px blend weight.
	return int64(width) * int64(height) * int64(slots*3+3)
}

func (e *SlitScanEffect) buildMaps(w, h, slots int) (slotMap []uint16, fracMap []uint8) {
	nPx := w * h
	slotMap = make([]uint16, nPx)
	fracMap = make([]uint8, nPx)

	maxSlot := float64(slots - 1)
	if maxSlot < 0 {
		maxSlot = 0
	}
	cx := float64(w-1) * 0.5
	cy := float64(h-1) * 0.5
	maxR := math.Hypot(cx, cy)
	if maxR < 1 {
		maxR = 1
	}
	wf := math.Max(1, float64(w-1))
	hf := math.Max(1, float64(h-1))

	idx := 0
	for y := 0; y < h; y++ {
		ny := float64(y) / hf
		dy := float64(y) - cy
		for x := 0; x < w; x++ {
			nx := float64(x) / wf
			var t float64
			switch e.Direction {
			case SlitRightToLeft:
				t = 1.0 - nx
			case SlitTopToBottom:
				t = ny
			case SlitDiagonal:
				t = 0.5 * (nx + ny)
			case SlitRadial:
				t = math.Hypot(float64(x)-cx, dy) / maxR
				if t > 1 {
					t = 1
				}
			default: // SlitLeftToRight
				t = nx
			}

			if e.Slices >= 2 {
				band := math.Floor(t * float64(e.Slices))
				if band >= float64(e.Slices) {
					band = float64(e.Slices - 1)
				}
				t = band / float64(e.Slices-1)
			}

			pos := t * maxSlot
			s0 := int(math.Floor(pos))
			if s0 >= slots-1 {
				slotMap[idx] = uint16(slots - 1)
				fracMap[idx] = 0
			} else {
				slotMap[idx] = uint16(s0)
				if e.Slices >= 2 {
					fracMap[idx] = 0
				} else {
					fracMap[idx] = uint8(math.Round((pos - float64(s0)) * 255.0))
				}
			}
			idx++
		}
	}
	return slotMap, fracMap
}

func (e *SlitScanEffect) Process(ctx context.Context, in <-chan *image.RGBA, errc chan error) (<-chan *image.RGBA, chan error) {
	outc := make(chan *image.RGBA)
	go func() {
		defer close(outc)
		slots, stride := e.bufferLayout()
		var ring [][]byte
		var slotMap []uint16
		var fracMap []uint8
		var w, h int

		frameIdx := 0
		written := 0 // number of snapshots stored so far

		for img := range in {
			if ctx.Err() != nil {
				return
			}
			if ring == nil {
				w, h = img.Rect.Dx(), img.Rect.Dy()
				ring = make([][]byte, slots)
				slotMap, fracMap = e.buildMaps(w, h, slots)
			}

			// Always store frame 0, then capture a new ring snapshot every stride frames.
			if frameIdx == 0 || frameIdx%stride == 0 {
				idx := written % slots
				if ring[idx] == nil {
					ring[idx] = make([]byte, w*h*3)
				}
				packRGB(ring[idx], img)
				written++
			}
			newest := written - 1
			avail := written
			if avail > slots {
				avail = slots
			}

			out := image.NewRGBA(image.Rect(0, 0, w, h))
			nPx := w * h
			for p := 0; p < nPx; p++ {
				age := int(slotMap[p])
				if age >= avail {
					age = avail - 1
				}
				b0 := ring[(newest-age)%slots]
				si := p * 3
				di := p * 4

				frac := uint32(fracMap[p])
				if frac == 0 || age+1 >= avail {
					out.Pix[di] = b0[si]
					out.Pix[di+1] = b0[si+1]
					out.Pix[di+2] = b0[si+2]
					out.Pix[di+3] = 255
				} else {
					b1 := ring[(newest-age-1)%slots]
					inv := 255 - frac
					out.Pix[di] = uint8((uint32(b0[si])*inv + uint32(b1[si])*frac + 127) / 255)
					out.Pix[di+1] = uint8((uint32(b0[si+1])*inv + uint32(b1[si+1])*frac + 127) / 255)
					out.Pix[di+2] = uint8((uint32(b0[si+2])*inv + uint32(b1[si+2])*frac + 127) / 255)
					out.Pix[di+3] = 255
				}
			}

			frameIdx++
			select {
			case <-ctx.Done():
				return
			case outc <- out:
			}
		}
		log.Infof("slit scan effect done")
	}()
	return outc, errc
}

// ---------------------------------------------------------------------------
// 4. Chronophotography / Ghost Clones (Adaptive Median + Bounded Echo Ring)
// ---------------------------------------------------------------------------

// ChronoEchoEffect overlays N discrete translucent afterimage clones of any
// moving subject (bright or dark) behind the live sharp subject by comparing
// delayed snapshots against a live adaptive background model.
type ChronoEchoEffect struct {
	Spacing     int // Frame spacing between successive ghost clones
	EchoCount   int // Number of trailing clones (2..7)
	Sensitivity int // ChronoSubtle (1), ChronoBalanced (2), ChronoHigh (3)
}

func (e *ChronoEchoEffect) ExtraOutputFrames(_ int) int { return 0 }

func (e *ChronoEchoEffect) normalized() (spacing, count, slots, stride int) {
	spacing = e.Spacing
	if spacing < 2 {
		spacing = 2
	}
	count = e.EchoCount
	if count < 2 {
		count = 2
	}
	if count > 7 {
		count = 7
	}
	totalSpan := count * spacing
	if totalSpan+1 <= chronoMaxBufferSlots {
		slots = totalSpan + 1
		stride = 1
	} else {
		slots = chronoMaxBufferSlots
		stride = (totalSpan + slots - 1) / slots
		if stride < 1 {
			stride = 1
		}
	}
	return spacing, count, slots, stride
}

func (e *ChronoEchoEffect) EstimateMemoryBytes(width, height int) int64 {
	_, _, slots, _ := e.normalized()
	// slots RGB24 frames (3 B/px) + adaptive background uint16 RGB (6 B/px).
	return int64(width) * int64(height) * int64(slots*3+6)
}

func (e *ChronoEchoEffect) thresholds() (low, high int) {
	switch e.Sensitivity {
	case ChronoSubtle:
		return 54, 130
	case ChronoHigh:
		return 20, 68
	default: // ChronoBalanced
		return 34, 96
	}
}

func (e *ChronoEchoEffect) Process(ctx context.Context, in <-chan *image.RGBA, errc chan error) (<-chan *image.RGBA, chan error) {
	outc := make(chan *image.RGBA)
	go func() {
		defer close(outc)
		spacing, echoCount, slots, stride := e.normalized()
		lowT, highT := e.thresholds()
		tSpan := highT - lowT
		if tSpan < 1 {
			tSpan = 1
		}
		const bgStepQ8 uint32 = 2 << 8

		var bg []uint16
		var ring [][]byte
		var curRGB []byte
		var w, h int
		frameIdx := 0
		written := 0

		for img := range in {
			if ctx.Err() != nil {
				return
			}
			if bg == nil {
				w, h = img.Rect.Dx(), img.Rect.Dy()
				bg = make([]uint16, w*h*3)
				curRGB = make([]byte, w*h*3)
				ring = make([][]byte, slots)
				packRGB(curRGB, img)
				for i, v := range curRGB {
					bg[i] = uint16(v) << 8
				}
			} else {
				packRGB(curRGB, img)
				for i, v := range curRGB {
					curQ8 := uint32(v) << 8
					m := uint32(bg[i])
					if curQ8 > m+bgStepQ8 {
						bg[i] = uint16(m + bgStepQ8)
					} else if curQ8+bgStepQ8 < m {
						bg[i] = uint16(m - bgStepQ8)
					} else {
						bg[i] = uint16(curQ8)
					}
				}
			}

			if frameIdx == 0 || frameIdx%stride == 0 {
				idx := written % slots
				if ring[idx] == nil {
					ring[idx] = make([]byte, w*h*3)
				}
				copy(ring[idx], curRGB)
				written++
			}
			newest := written - 1
			avail := written
			if avail > slots {
				avail = slots
			}

			// Start with live frame as base, blend echoes oldest -> newest, then
			// restore live moving subject sharply on top so clones trail behind it.
			out := image.NewRGBA(image.Rect(0, 0, w, h))
			unpackRGBIntoRGBA(out.Pix, curRGB)

			// Gather available echo snapshots (oldest first).
			for k := echoCount; k >= 1; k-- {
				ageSlots := (k * spacing) / stride
				if ageSlots < 1 || ageSlots >= avail {
					continue
				}
				snap := ring[(newest-ageSlots)%slots]
				// Opacity decays smoothly from ~0.68 (nearest clone) down to ~0.20 (oldest).
				weight := 0.20 + 0.48*float64(echoCount-k+1)/float64(echoCount)
				wQ8 := int(math.Round(weight * 256.0))

				di := 0
				for si := 0; si < len(snap); si += 3 {
					bgR := byte((uint32(bg[si]) + 128) >> 8)
					bgG := byte((uint32(bg[si+1]) + 128) >> 8)
					bgB := byte((uint32(bg[si+2]) + 128) >> 8)
					dist := absDiffByte(snap[si], bgR) + absDiffByte(snap[si+1], bgG) + absDiffByte(snap[si+2], bgB)
					if dist > lowT {
						m := 256
						if dist < highT {
							m = ((dist - lowT) * 256) / tSpan
						}
						a := (m * wQ8) >> 8
						inv := 256 - a
						out.Pix[di] = byte((int(out.Pix[di])*inv + int(snap[si])*a) >> 8)
						out.Pix[di+1] = byte((int(out.Pix[di+1])*inv + int(snap[si+1])*a) >> 8)
						out.Pix[di+2] = byte((int(out.Pix[di+2])*inv + int(snap[si+2])*a) >> 8)
					}
					di += 4
				}
			}

			// Re-composite the live moving subject sharply on top of any overlapping clones.
			di := 0
			for si := 0; si < len(curRGB); si += 3 {
				bgR := byte((uint32(bg[si]) + 128) >> 8)
				bgG := byte((uint32(bg[si+1]) + 128) >> 8)
				bgB := byte((uint32(bg[si+2]) + 128) >> 8)
				dist := absDiffByte(curRGB[si], bgR) + absDiffByte(curRGB[si+1], bgG) + absDiffByte(curRGB[si+2], bgB)
				if dist > lowT {
					a := 256
					if dist < highT {
						a = ((dist - lowT) * 256) / tSpan
					}
					inv := 256 - a
					out.Pix[di] = byte((int(out.Pix[di])*inv + int(curRGB[si])*a) >> 8)
					out.Pix[di+1] = byte((int(out.Pix[di+1])*inv + int(curRGB[si+1])*a) >> 8)
					out.Pix[di+2] = byte((int(out.Pix[di+2])*inv + int(curRGB[si+2])*a) >> 8)
				}
				di += 4
			}

			frameIdx++
			select {
			case <-ctx.Done():
				return
			case outc <- out:
			}
		}
		log.Infof("chronophotography effect done")
	}()
	return outc, errc
}

// ---------------------------------------------------------------------------
// 5. Bioluminescent Motion Glow (O(1) RAM — 5 bytes/px!)
// ---------------------------------------------------------------------------

// MotionGlowEffect detects frame-to-frame motion above a noise floor, persists
// it in a single decaying energy buffer, and renders glowing color-mapped
// trails over a moody, original, or dark canvas backdrop.
type MotionGlowEffect struct {
	Persistence int // Trail persistence in frames
	Palette     int // PaletteSolarGold (0), PaletteArcticCyan (1), PaletteEmber (2)
	Backdrop    int // BackdropMoody (0), BackdropOriginal (1), BackdropDark (2)
}

func (e *MotionGlowEffect) ExtraOutputFrames(_ int) int { return 0 }

func (e *MotionGlowEffect) EstimateMemoryBytes(width, height int) int64 {
	// Previous frame RGB24 (3 B/px) + grayscale uint16 energy buffer (2 B/px).
	return int64(width) * int64(height) * 5
}

func (e *MotionGlowEffect) Process(ctx context.Context, in <-chan *image.RGBA, errc chan error) (<-chan *image.RGBA, chan error) {
	outc := make(chan *image.RGBA)
	go func() {
		defer close(outc)
		n := float64(e.Persistence)
		if n < 2 {
			n = 2
		}
		alpha := math.Pow(0.04, 1.0/n)
		decayQ16 := uint32(math.Round(alpha * 65536.0))
		if decayQ16 > 65535 {
			decayQ16 = 65535
		}

		palIdx := e.Palette
		if palIdx < 0 || palIdx >= len(motionGlowPalettes) {
			palIdx = PaletteSolarGold
		}
		pal := &motionGlowPalettes[palIdx]

		var prev []byte
		var energy []uint16
		var w, h int

		for img := range in {
			if ctx.Err() != nil {
				return
			}
			if prev == nil {
				w, h = img.Rect.Dx(), img.Rect.Dy()
				prev = make([]byte, w*h*3)
				energy = make([]uint16, w*h)
				packRGB(prev, img)
			} else {
				pi := 0
				ei := 0
				for y := 0; y < h; y++ {
					row := img.Pix[y*img.Stride : y*img.Stride+w*4]
					for si := 0; si < len(row); si += 4 {
						r, g, b := row[si], row[si+1], row[si+2]
						diff := (absDiffByte(r, prev[pi]) + absDiffByte(g, prev[pi+1]) + absDiffByte(b, prev[pi+2])) / 3
						prev[pi], prev[pi+1], prev[pi+2] = r, g, b

						var motion uint32
						if diff > 6 {
							motion = uint32(diff-6) * 1100
							if motion > 65535 {
								motion = 65535
							}
						}
						dec := (uint32(energy[ei]) * decayQ16) >> 16
						accum := dec + (motion >> 1)
						if motion > accum {
							accum = motion
						}
						if accum > 65535 {
							accum = 65535
						}
						energy[ei] = uint16(accum)
						pi += 3
						ei++
					}
				}
			}

			out := image.NewRGBA(image.Rect(0, 0, w, h))
			pi := 0
			di := 0
			for _, eVal := range energy {
				c := pal[eVal>>8]
				var br, bg, bb int
				switch e.Backdrop {
				case BackdropOriginal:
					br, bg, bb = int(prev[pi]), int(prev[pi+1]), int(prev[pi+2])
				case BackdropDark:
					br, bg, bb = 14, 19, 28
				default: // BackdropMoody — subtly dimmed cool twilight landscape
					luma := (54*int(prev[pi]) + 183*int(prev[pi+1]) + 19*int(prev[pi+2])) >> 8
					br = (int(prev[pi])*3 + luma*2) * 50 / 500
					bg = (int(prev[pi+1])*3 + luma*2) * 54 / 500
					bb = (int(prev[pi+2])*3 + luma*2) * 64 / 500
				}

				// Screen-like luminous blend: base + glow - base*glow/255.
				rOut := br + int(c[0]) - (br*int(c[0]))/255
				gOut := bg + int(c[1]) - (bg*int(c[1]))/255
				bOut := bb + int(c[2]) - (bb*int(c[2]))/255
				if rOut > 255 {
					rOut = 255
				}
				if gOut > 255 {
					gOut = 255
				}
				if bOut > 255 {
					bOut = 255
				}
				out.Pix[di] = byte(rOut)
				out.Pix[di+1] = byte(gOut)
				out.Pix[di+2] = byte(bOut)
				out.Pix[di+3] = 255
				pi += 3
				di += 4
			}

			select {
			case <-ctx.Done():
				return
			case outc <- out:
			}
		}
		log.Infof("motion glow effect done")
	}()
	return outc, errc
}
