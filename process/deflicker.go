package process

import (
	"context"
	"image"
	"math"

	log "github.com/sirupsen/logrus"
)

// Deflicker smooths subtle frame-to-frame brightness flicker (such as camera
// aperture jitter or auto-exposure jumps during sunrise/sunset) in linear light
// using Holt's double exponential trend smoothing on log-luminance.
//
// It requires O(1) memory (zero frame buffering) and applies a per-frame
// 256-entry linear-light LUT with soft highlight rolloff.
type Deflicker struct {
	Alpha   float64 // Level smoothing factor (default 0.15)
	Beta    float64 // Trend smoothing factor (default 0.03)
	MinGain float64 // Minimum exposure multiplier (default 0.82)
	MaxGain float64 // Maximum exposure multiplier (default 1.22)
}

// NewDeflicker returns a Deflicker stage with balanced photography defaults.
func NewDeflicker() *Deflicker {
	return &Deflicker{
		Alpha:   0.15,
		Beta:    0.08,
		MinGain: 0.82,
		MaxGain: 1.22,
	}
}

func meanLinearLuminance(img *image.RGBA) float64 {
	w, h := img.Rect.Dx(), img.Rect.Dy()
	if w <= 0 || h <= 0 {
		return 0
	}
	step := 1
	if w*h > 250000 {
		step = 2
	}
	var sum uint64
	var count uint64
	for y := 0; y < h; y += step {
		row := img.Pix[y*img.Stride : y*img.Stride+w*4]
		for x := 0; x < w; x += step {
			si := x * 4
			rLin := uint64(sRGBToLin16[row[si]])
			gLin := uint64(sRGBToLin16[row[si+1]])
			bLin := uint64(sRGBToLin16[row[si+2]])
			sum += (54*rLin + 183*gLin + 19*bLin) >> 8
			count++
		}
	}
	if count == 0 {
		return 0
	}
	return float64(sum) / float64(count)
}

func buildDeflickerLUT(gain float64) [256]byte {
	var lut [256]byte
	const knee = 58000.0
	const headroom = 65535.0 - knee
	for v := 0; v < 256; v++ {
		scaled := float64(sRGBToLin16[v]) * gain
		if scaled > knee && gain > 1.0 {
			excess := scaled - knee
			scaled = knee + headroom*excess/(headroom+excess)
		}
		if scaled < 0 {
			scaled = 0
		} else if scaled > 65535 {
			scaled = 65535
		}
		lut[v] = linear16ToSRGB(uint32(math.Round(scaled)))
	}
	return lut
}

func applyLUTRGBA(src *image.RGBA, lut *[256]byte) *image.RGBA {
	w, h := src.Rect.Dx(), src.Rect.Dy()
	out := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		srow := src.Pix[y*src.Stride : y*src.Stride+w*4]
		drow := out.Pix[y*out.Stride : y*out.Stride+w*4]
		for i := 0; i < len(drow); i += 4 {
			drow[i] = lut[srow[i]]
			drow[i+1] = lut[srow[i+1]]
			drow[i+2] = lut[srow[i+2]]
			drow[i+3] = 255
		}
	}
	return out
}

func (d *Deflicker) Process(ctx context.Context, in <-chan *image.RGBA, errc chan error) (<-chan *image.RGBA, chan error) {
	outc := make(chan *image.RGBA)
	go func() {
		defer close(outc)

		alpha := d.Alpha
		if alpha <= 0 || alpha > 1 {
			alpha = 0.15
		}
		beta := d.Beta
		if beta < 0 || beta > 1 {
			beta = 0.03
		}
		minGain := d.MinGain
		if minGain <= 0 {
			minGain = 0.82
		}
		maxGain := d.MaxGain
		if maxGain < minGain {
			maxGain = 1.22
		}

		initialized := false
		var level, trend float64

		for img := range in {
			if ctx.Err() != nil {
				return
			}

			meanY := meanLinearLuminance(img)
			gain := 1.0
			if meanY >= 8.0 {
				logY := math.Log(meanY)
				if !initialized {
					level = logY
					trend = 0
					initialized = true
				} else {
					prevLevel := level
					pred := level + trend
					level = alpha*logY + (1.0-alpha)*pred
					trend = beta*(level-prevLevel) + (1.0-beta)*trend
					if trend > 0.08 {
						trend = 0.08
					} else if trend < -0.08 {
						trend = -0.08
					}
					gain = math.Exp(level - logY)
					if gain < minGain {
						gain = minGain
					} else if gain > maxGain {
						gain = maxGain
					}
				}
			}

			out := img
			if math.Abs(gain-1.0) >= 0.0015 {
				lut := buildDeflickerLUT(gain)
				out = applyLUTRGBA(img, &lut)
			}

			select {
			case <-ctx.Done():
				return
			case outc <- out:
			}
		}
		log.Infof("auto-deflicker done")
	}()
	return outc, errc
}
