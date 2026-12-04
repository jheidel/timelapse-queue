package process

import (
	"context"
	"image"
	"image/color"
	"testing"

	"github.com/google/go-cmp/cmp"
)

func makeTestFrame(w, h int, seed byte) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, color.RGBA{
				R: byte((int(seed)*37 + x*13 + y*7) % 256),
				G: byte((int(seed)*73 + x*5 + y*19) % 256),
				B: byte((int(seed)*113 + x*29 + y*3) % 256),
				A: 255,
			})
		}
	}
	return img
}

func referenceApplySkip(window []int, skip int) []int {
	if skip <= 1 {
		return window
	}
	out := []int{}
	for _, v := range window {
		if v%skip == 0 {
			out = append(out, v)
		}
	}
	if len(out) == 0 || out[len(out)-1] != window[len(window)-1] {
		out = append(out, window[len(window)-1])
	}
	return out
}

func referenceBlendFrames(frames []*image.RGBA, indices []int, m Merger) *image.RGBA {
	acc := frames[indices[0]]
	w, h := acc.Rect.Dx(), acc.Rect.Dy()
	// Normalize single frame copy
	out := image.NewRGBA(image.Rect(0, 0, w, h))
	copyRGBAToTight(out, acc)
	for _, idx := range indices[1:] {
		out = m.Blend(out, frames[idx])
	}
	return out
}

func referenceStacker(frames []*image.RGBA, overlap, skip int, m Merger) []*image.RGBA {
	if len(frames) == 0 {
		return nil
	}
	var want []*image.RGBA
	if overlap == 0 {
		var cur *image.RGBA
		for _, f := range frames {
			if cur == nil {
				cur = image.NewRGBA(image.Rect(0, 0, f.Rect.Dx(), f.Rect.Dy()))
				copyRGBAToTight(cur, f)
			} else {
				cur = m.Blend(cur, f)
			}
			want = append(want, cur)
		}
		return want
	}

	var window []int
	for i := range frames {
		window = append(window, i)
		if len(window) > overlap {
			window = window[1:]
		}
		want = append(want, referenceBlendFrames(frames, referenceApplySkip(window, skip), m))
	}
	for len(window) > 1 {
		window = window[1:]
		want = append(want, referenceBlendFrames(frames, referenceApplySkip(window, skip), m))
	}
	return want
}

func TestStackerMatchesReference(t *testing.T) {
	tests := []struct {
		name    string
		nFrames int
		overlap int
		skip    int
		mode    string
		cropped bool
	}{
		{name: "lighten_no_skip", nFrames: 15, overlap: 4, skip: 0, mode: "lighten"},
		{name: "darken_no_skip", nFrames: 15, overlap: 4, skip: 0, mode: "darken"},
		{name: "lighten_skip1", nFrames: 12, overlap: 5, skip: 1, mode: "lighten"},
		{name: "lighten_skip3_end_ephemeral", nFrames: 14, overlap: 6, skip: 3, mode: "lighten"},
		{name: "lighten_skip3_end_retained", nFrames: 13, overlap: 6, skip: 3, mode: "lighten"},
		{name: "darken_skip3", nFrames: 17, overlap: 7, skip: 3, mode: "darken"},
		{name: "overlap_less_than_skip", nFrames: 10, overlap: 2, skip: 3, mode: "lighten"},
		{name: "overlap_one", nFrames: 6, overlap: 1, skip: 0, mode: "lighten"},
		{name: "short_clip_under_overlap", nFrames: 3, overlap: 10, skip: 3, mode: "lighten"},
		{name: "single_frame", nFrames: 1, overlap: 5, skip: 3, mode: "lighten"},
		{name: "empty_input", nFrames: 0, overlap: 5, skip: 3, mode: "lighten"},
		{name: "stack_all_lighten", nFrames: 8, overlap: 0, skip: 0, mode: "lighten"},
		{name: "stack_all_darken", nFrames: 8, overlap: 0, skip: 0, mode: "darken"},
		{name: "cropped_subimage_stride", nFrames: 12, overlap: 5, skip: 3, mode: "lighten", cropped: true},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var inputs []*image.RGBA
			for i := 0; i < tc.nFrames; i++ {
				f := makeTestFrame(16, 12, byte(i+1))
				if tc.cropped {
					f = f.SubImage(image.Rect(3, 2, 11, 9)).(*image.RGBA)
				}
				inputs = append(inputs, f)
			}

			merger := GetMergerByName(tc.mode)
			want := referenceStacker(inputs, tc.overlap, tc.skip, merger)

			inc := make(chan *image.RGBA)
			errc := make(chan error, 1)
			s := &Stacker{
				Overlap: tc.overlap,
				Skip:    tc.skip,
				Merger:  merger,
			}
			outc, _ := s.Process(context.Background(), inc, errc)
			go func() {
				defer close(inc)
				for _, f := range inputs {
					inc <- f
				}
			}()

			var got []*image.RGBA
			for img := range outc {
				got = append(got, img)
			}

			if len(got) != len(want) {
				t.Fatalf("frame count mismatch: got %d, want %d", len(got), len(want))
			}
			for i := range want {
				if diff := cmp.Diff(want[i].Rect, got[i].Rect); diff != "" {
					t.Fatalf("frame %d rect diff: %s", i, diff)
				}
				if diff := cmp.Diff(want[i].Pix, got[i].Pix); diff != "" {
					t.Fatalf("frame %d pixel mismatch (first diff): %s", i, diff[:min(len(diff), 400)])
				}
			}
		})
	}
}

func TestWindowQueueMemoryBound(t *testing.T) {
	tests := []struct {
		name      string
		total     int
		overlap   int
		skip      int
		maxBufCap int // maximum allowed RGB24 buffers (K + 2)
	}{
		{name: "overlap60_skip3", total: 200, overlap: 60, skip: 3, maxBufCap: 22},
		{name: "overlap60_skip0", total: 200, overlap: 60, skip: 0, maxBufCap: 62},
		{name: "overlap120_skip3", total: 300, overlap: 120, skip: 3, maxBufCap: 42},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			q := newWindowQueue(8, 6, &Lighten{})
			winStart := 0
			peakBufs := 0
			frameImg := makeTestFrame(8, 6, 1)

			for f := 0; f < tc.total; f++ {
				if f-winStart+1 > tc.overlap {
					if oldest, has := q.OldestFrame(); has && oldest == winStart {
						q.Pop()
					}
					winStart++
				}
				if tc.skip <= 1 || f%tc.skip == 0 {
					q.PushRGBA(f, frameImg)
					_ = q.EmitRGBA(nil)
				} else {
					_ = q.EmitRGBA(frameImg)
				}
				if b := q.AllocatedBuffers(); b > peakBufs {
					peakBufs = b
				}
			}
			if peakBufs > tc.maxBufCap {
				t.Errorf("peak RGB24 buffers = %d, want <= %d", peakBufs, tc.maxBufCap)
			}

			// Verify drain releases all buffers.
			lastFrame := tc.total - 1
			for winStart <= lastFrame {
				if oldest, has := q.OldestFrame(); has && oldest == winStart {
					q.PopDiscard()
				}
				winStart++
			}
			if b := q.AllocatedBuffers(); b != 0 {
				t.Errorf("buffers remaining after drain = %d, want 0", b)
			}
		})
	}
}
