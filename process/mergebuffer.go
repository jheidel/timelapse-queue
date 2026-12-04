package process

import (
	"image"
)

// WindowQueue maintains a sliding window of packed RGB24 frames and computes
// associative/commutative blends (Lighten / Darken) in O(1) amortized blends
// per frame using a two-stack queue.
//
// Compared to caching arbitrary subsets of full RGBA images, this:
//   - Stores RGB24 (3 bytes/px instead of 4, saving 25% memory).
//   - Bounds live frames to at most K+1 (plus 1 recycled buffer) instead of 2W-1.
//   - Computes suffix blends in-place during back->front transfers (zero extra
//     allocations on window rollover).
type WindowQueue struct {
	w, h    int
	pixSize int
	op      bytesMerger

	// front holds suffix aggregates in reverse order so front[len(front)-1] is
	// the oldest frame and holds the blend of all frames currently in front.
	front []rgbFrame

	// back holds raw frames in arrival order (back[0] is oldest in back).
	back []rgbFrame

	// backAgg caches the blend of all frames in back whenever len(back) >= 2.
	backAgg []byte

	// free holds at most 1 recycled RGB24 buffer to avoid repeated large allocations.
	free [][]byte
}

type rgbFrame struct {
	frame int
	pix   []byte
}

func newWindowQueue(w, h int, op bytesMerger) *WindowQueue {
	return &WindowQueue{
		w:       w,
		h:       h,
		pixSize: w * h * 3,
		op:      op,
	}
}

func (q *WindowQueue) Len() int {
	return len(q.front) + len(q.back)
}

// AllocatedBuffers returns the number of RGB24 pixel buffers currently held by
// the queue (front + back + backAgg + free). Useful for testing memory bounds.
func (q *WindowQueue) AllocatedBuffers() int {
	n := len(q.front) + len(q.back) + len(q.free)
	if q.backAgg != nil {
		n++
	}
	return n
}

func (q *WindowQueue) alloc() []byte {
	if n := len(q.free); n > 0 {
		pix := q.free[n-1]
		q.free[n-1] = nil
		q.free = q.free[:n-1]
		return pix
	}
	return make([]byte, q.pixSize)
}

func (q *WindowQueue) release(pix []byte, recycle bool) {
	if recycle && len(q.free) < 1 {
		q.free = append(q.free, pix)
	}
}

// OldestFrame returns the frame index of the oldest retained frame in the queue.
func (q *WindowQueue) OldestFrame() (int, bool) {
	if len(q.front) > 0 {
		return q.front[len(q.front)-1].frame, true
	}
	if len(q.back) > 0 {
		return q.back[0].frame, true
	}
	return 0, false
}

// PushRGBA packs img into an RGB24 buffer and appends it to the window.
func (q *WindowQueue) PushRGBA(frame int, img *image.RGBA) {
	pix := q.alloc()
	packRGB(pix, img)
	q.pushRGB(frame, pix)
}

func (q *WindowQueue) pushRGB(frame int, pix []byte) {
	q.back = append(q.back, rgbFrame{frame: frame, pix: pix})
	switch len(q.back) {
	case 1:
		// back[0].pix itself is the aggregate of back.
	case 2:
		if q.backAgg == nil {
			q.backAgg = make([]byte, q.pixSize)
		}
		q.op.blendRGB(q.backAgg, q.back[0].pix, q.back[1].pix)
	default:
		q.op.blendInPlace(q.backAgg, pix)
	}
}

func (q *WindowQueue) transferBackToFront() {
	for i := len(q.back) - 1; i >= 0; i-- {
		cur := q.back[i]
		q.back[i] = rgbFrame{}
		if len(q.front) > 0 {
			// Overwrite cur.pix in-place with blend(cur, prevSuffix).
			q.op.blendInPlace(cur.pix, q.front[len(q.front)-1].pix)
		}
		q.front = append(q.front, cur)
	}
	q.back = q.back[:0]
}

// Pop evicts the oldest frame from the queue and recycles its buffer for reuse.
func (q *WindowQueue) Pop() {
	q.pop(true)
}

// PopDiscard evicts the oldest frame and releases its memory for GC (used when
// draining the window at the end of a sequence).
func (q *WindowQueue) PopDiscard() {
	for i := range q.free {
		q.free[i] = nil
	}
	q.free = q.free[:0]
	q.pop(false)
	if len(q.back) == 0 {
		q.backAgg = nil
	}
}

func (q *WindowQueue) pop(recycle bool) {
	if len(q.front) == 0 {
		if len(q.back) == 0 {
			return
		}
		q.transferBackToFront()
	}
	n := len(q.front) - 1
	top := q.front[n]
	q.front[n] = rgbFrame{}
	q.front = q.front[:n]
	q.release(top.pix, recycle)
}

func (q *WindowQueue) backAggregate() []byte {
	switch len(q.back) {
	case 0:
		return nil
	case 1:
		return q.back[0].pix
	default:
		return q.backAgg
	}
}

// EmitRGBA produces a tight RGBA image containing the blend of all frames
// currently in the queue plus an optional ephemeral extra frame.
func (q *WindowQueue) EmitRGBA(extra *image.RGBA) *image.RGBA {
	out := image.NewRGBA(image.Rect(0, 0, q.w, q.h))
	if q.pixSize == 0 {
		return out
	}

	var frontPix []byte
	if len(q.front) > 0 {
		frontPix = q.front[len(q.front)-1].pix
	}
	backPix := q.backAggregate()

	switch {
	case frontPix != nil && backPix != nil:
		q.op.blendRGBToRGBA(out.Pix, frontPix, backPix)
		if extra != nil {
			q.op.blendRGBAIntoRGBA(out, extra)
		}
	case frontPix != nil:
		unpackRGBIntoRGBA(out.Pix, frontPix)
		if extra != nil {
			q.op.blendRGBAIntoRGBA(out, extra)
		}
	case backPix != nil:
		unpackRGBIntoRGBA(out.Pix, backPix)
		if extra != nil {
			q.op.blendRGBAIntoRGBA(out, extra)
		}
	case extra != nil:
		copyRGBAToTight(out, extra)
	}
	return out
}

func packRGB(dst []byte, img *image.RGBA) {
	w := img.Rect.Dx()
	h := img.Rect.Dy()
	if w == 0 || h == 0 {
		return
	}
	_ = dst[w*h*3-1]
	di := 0
	for y := 0; y < h; y++ {
		row := img.Pix[y*img.Stride : y*img.Stride+w*4]
		for si := 0; si < len(row); si += 4 {
			dst[di] = row[si]
			dst[di+1] = row[si+1]
			dst[di+2] = row[si+2]
			di += 3
		}
	}
}

func unpackRGBIntoRGBA(dst, src []byte) {
	if len(src) == 0 {
		return
	}
	_ = src[len(src)-1]
	_ = dst[(len(src)/3)*4-1]
	di := 0
	for si := 0; si < len(src); si += 3 {
		dst[di] = src[si]
		dst[di+1] = src[si+1]
		dst[di+2] = src[si+2]
		dst[di+3] = 255
		di += 4
	}
}

func copyRGBAToTight(dst, src *image.RGBA) {
	w := src.Rect.Dx()
	h := src.Rect.Dy()
	for y := 0; y < h; y++ {
		srow := src.Pix[y*src.Stride : y*src.Stride+w*4]
		drow := dst.Pix[y*dst.Stride : y*dst.Stride+w*4]
		copy(drow, srow)
	}
}
