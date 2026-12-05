package filebrowse

import (
	"context"
	"fmt"
	"image"
	"io"
	"math"
)

// MultipartTimelapse combines two or more ITimelapse parts (image sequences
// and/or video files) into one continuous sequence.
type MultipartTimelapse struct {
	Parts []ITimelapse
}

func (t *MultipartTimelapse) resolvePart(idx int) (ITimelapse, int) {
	rem := idx
	for _, p := range t.Parts {
		c := p.ImageCount()
		if rem < c {
			return p, rem
		}
		rem -= c
	}
	panic("out of bounds for multipart")
}

func (t *MultipartTimelapse) GetPathForIndex(idx int) string {
	p, local := t.resolvePart(idx)
	return p.GetPathForIndex(local)
}

func (t *MultipartTimelapse) GetOutputFullPath(base string) string {
	return t.Parts[0].GetOutputFullPath(base)
}

func (t *MultipartTimelapse) GetOutputFullPathInDir(outputDir, base string) (string, error) {
	return t.Parts[0].GetOutputFullPathInDir(outputDir, base)
}

func (t *MultipartTimelapse) SourcePaths() []string {
	var paths []string
	for _, p := range t.Parts {
		paths = append(paths, p.SourcePaths()...)
	}
	return paths
}

func (t *MultipartTimelapse) ImageCount() int {
	s := 0
	for _, p := range t.Parts {
		s += p.ImageCount()
	}
	return s
}

func (t *MultipartTimelapse) Kind() string {
	if len(t.Parts) == 0 {
		return KindImages
	}
	first := t.Parts[0].Kind()
	for _, p := range t.Parts[1:] {
		if p.Kind() != first {
			return KindMixed
		}
	}
	return first
}

func (t *MultipartTimelapse) FrameDimensions(ctx context.Context) (int, int, error) {
	if len(t.Parts) == 0 {
		return 0, 0, fmt.Errorf("multipart timelapse has no parts")
	}
	return t.Parts[0].FrameDimensions(ctx)
}

func (t *MultipartTimelapse) View() *TimelapseView {
	firstView := t.Parts[0].View()
	view := &TimelapseView{
		Kind:           t.Kind(),
		OutputPath:     firstView.OutputPath,
		Count:          t.ImageCount(),
		DurationString: toDuration(t),
		ExistingFiles:  existingOutputFiles(t.GetOutputFullPath("")),
	}
	if view.Kind == KindVideo {
		var totalDur float64
		for _, p := range t.Parts {
			pv := p.View()
			totalDur += pv.DurationSec
		}
		view.DurationSec = totalDur
		view.SourceFPS = firstView.SourceFPS
		view.Width = firstView.Width
		view.Height = firstView.Height
		view.VideoCodec = firstView.VideoCodec
	}
	return view
}

func (t *MultipartTimelapse) TimelapseName() string {
	return fmt.Sprintf("%s (%d parts)", t.Parts[0].TimelapseName(), len(t.Parts))
}

func (t *MultipartTimelapse) ImagePath() string {
	return t.Parts[0].ImagePath()
}

func (t *MultipartTimelapse) WriteFrameJPEG(ctx context.Context, idx int, thumb bool, w io.Writer) error {
	count := t.ImageCount()
	if idx < 0 || idx >= count {
		return fmt.Errorf("index out of timelapse range %d to %d", 0, count-1)
	}
	p, local := t.resolvePart(idx)
	return p.WriteFrameJPEG(ctx, local, thumb, w)
}

func (t *MultipartTimelapse) DecodePreviewFrames(ctx context.Context, indices []int, maxDim int) ([]*image.RGBA, error) {
	if len(indices) == 0 {
		return nil, nil
	}
	out := make([]*image.RGBA, len(indices))

	// Group contiguous indices belonging to the same part so video parts keep
	// single-pass batch decoding wherever possible.
	type partRun struct {
		part      ITimelapse
		slots     []int
		localIdxs []int
	}
	var runs []partRun
	for slot, globalIdx := range indices {
		p, local := t.resolvePart(globalIdx)
		if len(runs) > 0 && runs[len(runs)-1].part == p {
			runs[len(runs)-1].slots = append(runs[len(runs)-1].slots, slot)
			runs[len(runs)-1].localIdxs = append(runs[len(runs)-1].localIdxs, local)
		} else {
			runs = append(runs, partRun{
				part:      p,
				slots:     []int{slot},
				localIdxs: []int{local},
			})
		}
	}

	for _, run := range runs {
		frames, err := run.part.DecodePreviewFrames(ctx, run.localIdxs, maxDim)
		if err != nil {
			return nil, err
		}
		for i, slot := range run.slots {
			out[slot] = frames[i]
		}
	}
	return out, nil
}

func (t *MultipartTimelapse) OpenFrameStream(ctx context.Context, opts FrameStreamOptions) (<-chan *image.RGBA, chan error) {
	imagec := make(chan *image.RGBA)
	errc := make(chan error, 1)

	go func() {
		defer close(imagec)
		defer close(errc)

		total := t.ImageCount()
		if total <= 0 {
			return
		}
		start := opts.StartFrame
		if start < 0 {
			start = 0
		}
		end := opts.EndFrame
		if end <= 0 || end >= total {
			end = total - 1
		}
		if end < start {
			return
		}
		skip := opts.Skip
		if skip < 1 {
			skip = 1
		}

		// Carry exact cadence across part boundaries.
		partOffset := 0
		nextGlobalFrame := start
		nextGlobalSec := 0.0
		elapsedSec := 0.0
		startedTime := false

		for _, part := range t.Parts {
			pCount := part.ImageCount()
			partStart := partOffset
			partEnd := partOffset + pCount - 1
			partOffset += pCount

			if pCount <= 0 {
				continue
			}

			var partDur float64
			var partFPS float64
			if v, ok := part.(*VideoTimelapse); ok {
				if err := v.ensureProbed(ctx); err != nil {
					errc <- err
					return
				}
				partDur = v.DurationSec
				partFPS = v.SourceFPS
			}

			if partEnd < start || partStart > end {
				elapsedSec += partDur
				continue
			}

			localStart := 0
			if start > partStart {
				localStart = start - partStart
			}
			localEnd := pCount - 1
			if end < partEnd {
				localEnd = end - partStart
			}

			var subOpts FrameStreamOptions
			if opts.ExtractIntervalSec > 0 && partFPS > 0 {
				winStartSec := elapsedSec + float64(localStart)/partFPS
				winEndSec := elapsedSec + partDur
				if localEnd < pCount-1 {
					winEndSec = elapsedSec + float64(localEnd+1)/partFPS
				}
				if !startedTime {
					nextGlobalSec = winStartSec
					startedTime = true
				}
				if nextGlobalSec >= winEndSec {
					elapsedSec += partDur
					continue
				}
				localStartSec := nextGlobalSec - elapsedSec
				if localStartSec < 0 {
					localStartSec = 0
				}
				adjStart := int(math.Round(localStartSec * partFPS))
				if adjStart < localStart {
					adjStart = localStart
				}
				if adjStart > localEnd {
					elapsedSec += partDur
					continue
				}
				subOpts = FrameStreamOptions{
					StartFrame:         adjStart,
					EndFrame:           localEnd,
					ExtractIntervalSec: opts.ExtractIntervalSec,
				}
				// Advance nextGlobalSec past the last sample emitted by this part.
				avail := (winEndSec - nextGlobalSec)
				steps := int(math.Floor(avail/opts.ExtractIntervalSec)) + 1
				if steps < 1 {
					steps = 1
				}
				nextGlobalSec += float64(steps) * opts.ExtractIntervalSec
			} else {
				if nextGlobalFrame > partEnd {
					elapsedSec += partDur
					continue
				}
				adjStart := nextGlobalFrame - partStart
				if adjStart < localStart {
					adjStart = localStart
				}
				if adjStart > localEnd {
					elapsedSec += partDur
					continue
				}
				subOpts = FrameStreamOptions{
					StartFrame: adjStart,
					EndFrame:   localEnd,
					Skip:       skip,
				}
				// Advance nextGlobalFrame to the first frame >= partStart+localEnd+1 on the skip grid.
				emitted := (localEnd-adjStart)/skip + 1
				nextGlobalFrame = partStart + adjStart + emitted*skip
			}

			elapsedSec += partDur

			subImgC, subErrC := part.OpenFrameStream(ctx, subOpts)
			for img := range subImgC {
				select {
				case <-ctx.Done():
					return
				case imagec <- img:
				}
			}
			if err := <-subErrC; err != nil {
				errc <- err
				return
			}
		}
	}()

	return imagec, errc
}
