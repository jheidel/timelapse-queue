package process

import (
	"context"
	"image"

	log "github.com/sirupsen/logrus"
)

type Stacker struct {
	// Number of frames to overlap; 0 overlaps all frames.
	Overlap int
	// Number of frames to skip during overlap; 0 disables.
	Skip int

	// The underlying merge processor.
	Merger Merger
}

type Merger interface {
	Blend(img1, img2 *image.RGBA) *image.RGBA
}

// bytesMerger is implemented by element-wise mergers (Lighten, Darken) to
// operate directly on tight RGB24 buffers without allocating per-blend images.
type bytesMerger interface {
	blendInPlace(dst, src []byte)
	blendRGB(dst, a, b []byte)
	blendRGBToRGBA(dstRGBA, aRGB, bRGB []byte)
	blendRGBAIntoRGB(dstRGB []byte, src *image.RGBA)
	blendRGBAIntoRGBA(dst, src *image.RGBA)
}

func GetMergerByName(mode string) Merger {
	switch mode {
	case EffectLighten:
		return &Lighten{}
	case EffectDarken:
		return &Darken{}
	case EffectLumaLighten:
		return &LumaLighten{}
	case EffectLumaDarken:
		return &LumaDarken{}
	default:
		return nil
	}
}

type Lighten struct{}

func (l *Lighten) Blend(img1, img2 *image.RGBA) *image.RGBA {
	w, h := img1.Rect.Dx(), img1.Rect.Dy()
	m := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		r1 := img1.Pix[y*img1.Stride : y*img1.Stride+w*4]
		r2 := img2.Pix[y*img2.Stride : y*img2.Stride+w*4]
		rm := m.Pix[y*m.Stride : y*m.Stride+w*4]
		for i := 0; i < len(rm); i++ {
			if r1[i] > r2[i] {
				rm[i] = r1[i]
			} else {
				rm[i] = r2[i]
			}
		}
	}
	return m
}

func (l *Lighten) blendInPlace(dst, src []byte) {
	if len(dst) == 0 {
		return
	}
	_ = src[len(dst)-1]
	for i, v := range src[:len(dst)] {
		if v > dst[i] {
			dst[i] = v
		}
	}
}

func (l *Lighten) blendRGB(dst, a, b []byte) {
	if len(dst) == 0 {
		return
	}
	_ = a[len(dst)-1]
	_ = b[len(dst)-1]
	for i := range dst {
		if a[i] > b[i] {
			dst[i] = a[i]
		} else {
			dst[i] = b[i]
		}
	}
}

func (l *Lighten) blendRGBToRGBA(dstRGBA, aRGB, bRGB []byte) {
	if len(aRGB) == 0 {
		return
	}
	_ = aRGB[len(aRGB)-1]
	_ = bRGB[len(aRGB)-1]
	_ = dstRGBA[(len(aRGB)/3)*4-1]
	di := 0
	for si := 0; si < len(aRGB); si += 3 {
		r := aRGB[si]
		if bRGB[si] > r {
			r = bRGB[si]
		}
		g := aRGB[si+1]
		if bRGB[si+1] > g {
			g = bRGB[si+1]
		}
		b := aRGB[si+2]
		if bRGB[si+2] > b {
			b = bRGB[si+2]
		}
		dstRGBA[di] = r
		dstRGBA[di+1] = g
		dstRGBA[di+2] = b
		dstRGBA[di+3] = 255
		di += 4
	}
}

func (l *Lighten) blendRGBAIntoRGB(dstRGB []byte, src *image.RGBA) {
	w, h := src.Rect.Dx(), src.Rect.Dy()
	if w == 0 || h == 0 {
		return
	}
	_ = dstRGB[w*h*3-1]
	di := 0
	for y := 0; y < h; y++ {
		row := src.Pix[y*src.Stride : y*src.Stride+w*4]
		for si := 0; si < len(row); si += 4 {
			if row[si] > dstRGB[di] {
				dstRGB[di] = row[si]
			}
			if row[si+1] > dstRGB[di+1] {
				dstRGB[di+1] = row[si+1]
			}
			if row[si+2] > dstRGB[di+2] {
				dstRGB[di+2] = row[si+2]
			}
			di += 3
		}
	}
}

func (l *Lighten) blendRGBAIntoRGBA(dst, src *image.RGBA) {
	w, h := src.Rect.Dx(), src.Rect.Dy()
	for y := 0; y < h; y++ {
		srow := src.Pix[y*src.Stride : y*src.Stride+w*4]
		drow := dst.Pix[y*dst.Stride : y*dst.Stride+w*4]
		for i := 0; i < len(drow); i += 4 {
			if srow[i] > drow[i] {
				drow[i] = srow[i]
			}
			if srow[i+1] > drow[i+1] {
				drow[i+1] = srow[i+1]
			}
			if srow[i+2] > drow[i+2] {
				drow[i+2] = srow[i+2]
			}
		}
	}
}

type Darken struct{}

func (d *Darken) Blend(img1, img2 *image.RGBA) *image.RGBA {
	w, h := img1.Rect.Dx(), img1.Rect.Dy()
	m := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		r1 := img1.Pix[y*img1.Stride : y*img1.Stride+w*4]
		r2 := img2.Pix[y*img2.Stride : y*img2.Stride+w*4]
		rm := m.Pix[y*m.Stride : y*m.Stride+w*4]
		for i := 0; i < len(rm); i++ {
			if r1[i] < r2[i] {
				rm[i] = r1[i]
			} else {
				rm[i] = r2[i]
			}
		}
	}
	return m
}

func (d *Darken) blendInPlace(dst, src []byte) {
	if len(dst) == 0 {
		return
	}
	_ = src[len(dst)-1]
	for i, v := range src[:len(dst)] {
		if v < dst[i] {
			dst[i] = v
		}
	}
}

func (d *Darken) blendRGB(dst, a, b []byte) {
	if len(dst) == 0 {
		return
	}
	_ = a[len(dst)-1]
	_ = b[len(dst)-1]
	for i := range dst {
		if a[i] < b[i] {
			dst[i] = a[i]
		} else {
			dst[i] = b[i]
		}
	}
}

func (d *Darken) blendRGBToRGBA(dstRGBA, aRGB, bRGB []byte) {
	if len(aRGB) == 0 {
		return
	}
	_ = aRGB[len(aRGB)-1]
	_ = bRGB[len(aRGB)-1]
	_ = dstRGBA[(len(aRGB)/3)*4-1]
	di := 0
	for si := 0; si < len(aRGB); si += 3 {
		r := aRGB[si]
		if bRGB[si] < r {
			r = bRGB[si]
		}
		g := aRGB[si+1]
		if bRGB[si+1] < g {
			g = bRGB[si+1]
		}
		b := aRGB[si+2]
		if bRGB[si+2] < b {
			b = bRGB[si+2]
		}
		dstRGBA[di] = r
		dstRGBA[di+1] = g
		dstRGBA[di+2] = b
		dstRGBA[di+3] = 255
		di += 4
	}
}

func (d *Darken) blendRGBAIntoRGB(dstRGB []byte, src *image.RGBA) {
	w, h := src.Rect.Dx(), src.Rect.Dy()
	if w == 0 || h == 0 {
		return
	}
	_ = dstRGB[w*h*3-1]
	di := 0
	for y := 0; y < h; y++ {
		row := src.Pix[y*src.Stride : y*src.Stride+w*4]
		for si := 0; si < len(row); si += 4 {
			if row[si] < dstRGB[di] {
				dstRGB[di] = row[si]
			}
			if row[si+1] < dstRGB[di+1] {
				dstRGB[di+1] = row[si+1]
			}
			if row[si+2] < dstRGB[di+2] {
				dstRGB[di+2] = row[si+2]
			}
			di += 3
		}
	}
}

func (d *Darken) blendRGBAIntoRGBA(dst, src *image.RGBA) {
	w, h := src.Rect.Dx(), src.Rect.Dy()
	for y := 0; y < h; y++ {
		srow := src.Pix[y*src.Stride : y*src.Stride+w*4]
		drow := dst.Pix[y*dst.Stride : y*dst.Stride+w*4]
		for i := 0; i < len(drow); i += 4 {
			if srow[i] < drow[i] {
				drow[i] = srow[i]
			}
			if srow[i+1] < drow[i+1] {
				drow[i+1] = srow[i+1]
			}
			if srow[i+2] < drow[i+2] {
				drow[i+2] = srow[i+2]
			}
		}
	}
}

func (s *Stacker) isRetained(frame int) bool {
	return s.Skip <= 1 || frame%s.Skip == 0
}

func (s *Stacker) overlapWindow(ctx context.Context, inc <-chan *image.RGBA, outc chan<- *image.RGBA) {
	bm, ok := s.Merger.(bytesMerger)
	if !ok {
		panic("unsupported merger type")
	}

	var q *WindowQueue
	winStart := 0
	frame := 0
	var lastImg *image.RGBA
	lastRetained := false

	for img := range inc {
		if ctx.Err() != nil {
			return
		}
		if q == nil {
			q = newWindowQueue(img.Rect.Dx(), img.Rect.Dy(), bm)
		}

		if frame-winStart+1 > s.Overlap {
			if oldest, has := q.OldestFrame(); has && oldest == winStart {
				q.Pop()
			}
			winStart++
		}

		retained := s.isRetained(frame)
		var out *image.RGBA
		if retained {
			q.PushRGBA(frame, img)
			out = q.EmitRGBA(nil)
			lastImg = nil
		} else {
			out = q.EmitRGBA(img)
			lastImg = img
		}
		lastRetained = retained

		select {
		case <-ctx.Done():
			return
		case outc <- out:
		}
		frame++
	}

	if q == nil {
		return
	}

	lastFrame := frame - 1
	for winStart < lastFrame {
		if oldest, has := q.OldestFrame(); has && oldest == winStart {
			q.PopDiscard()
		}
		winStart++

		var extra *image.RGBA
		if !lastRetained {
			extra = lastImg
		}
		out := q.EmitRGBA(extra)

		select {
		case <-ctx.Done():
			return
		case outc <- out:
		}
	}
}

func (s *Stacker) overlapAll(ctx context.Context, inc <-chan *image.RGBA, outc chan<- *image.RGBA) {
	bm, ok := s.Merger.(bytesMerger)
	if !ok {
		panic("unsupported merger type")
	}

	var hist []byte
	var w, h int
	for img := range inc {
		if ctx.Err() != nil {
			return
		}
		if hist == nil {
			w, h = img.Rect.Dx(), img.Rect.Dy()
			hist = make([]byte, w*h*3)
			packRGB(hist, img)
		} else {
			bm.blendRGBAIntoRGB(hist, img)
		}
		out := image.NewRGBA(image.Rect(0, 0, w, h))
		unpackRGBIntoRGBA(out.Pix, hist)
		select {
		case <-ctx.Done():
			return
		case outc <- out:
		}
	}
}

func (s *Stacker) Process(ctx context.Context, inc <-chan *image.RGBA, errc chan error) (<-chan *image.RGBA, chan error) {
	outc := make(chan *image.RGBA)
	go func() {
		defer close(outc)
		if s.Overlap > 0 {
			s.overlapWindow(ctx, inc, outc)
		} else {
			s.overlapAll(ctx, inc, outc)
		}
		log.Infof("stacker done")
	}()
	return outc, errc
}
