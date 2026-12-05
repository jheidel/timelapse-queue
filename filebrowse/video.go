package filebrowse

import (
	"bytes"
	"container/list"
	"context"
	"errors"
	"fmt"
	"image"
	"io"
	"math"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"timelapse-queue/util"
)

const (
	// sparseSeekThresholdSec switches video frame extraction from single-process
	// streaming decode to parallel keyframe seeking when the interval between
	// extracted frames is at least 3 seconds.
	sparseSeekThresholdSec = 3.0

	// videoThumbCacheMaxBytes caps cached video thumbnails in memory (~16 MiB).
	videoThumbCacheMaxBytes = 16 << 20

	// singleFrameTimeout bounds individual single-frame FFmpeg seek calls.
	singleFrameTimeout = 20 * time.Second
)

// VideoTimelapse represents a single video file exposed as an ITimelapse source.
type VideoTimelapse struct {
	Name             string  `json:"Name"`
	Path             string  `json:"Path"`
	ParentPath       string  `json:"ParentPath"`
	KindField        string  `json:"Kind"`
	Count            int     `json:"Count"`
	DurationSec      float64 `json:"DurationSec,omitempty"`
	SourceFPS        float64 `json:"SourceFPS,omitempty"`
	Width            int     `json:"Width,omitempty"`
	Height           int     `json:"Height,omitempty"`
	VideoCodec       string  `json:"VideoCodec,omitempty"`
	FileSize         int64   `json:"FileSize,omitempty"`
	ModTime          string  `json:"ModTime,omitempty"`
	Probed           bool    `json:"Probed"`
	IsRenderedOutput bool    `json:"IsRenderedOutput,omitempty"`

	absPath string
	modTime int64
	browser *FileBrowser
	probeMu sync.Mutex
}

func (v *VideoTimelapse) TimelapseName() string {
	return v.Name
}

func (v *VideoTimelapse) Kind() string {
	return KindVideo
}

func (v *VideoTimelapse) ImagePath() string {
	return v.Path
}

func (v *VideoTimelapse) GetPathForIndex(idx int) string {
	return v.absPath
}

func (v *VideoTimelapse) GetOutputFullPath(base string) string {
	return v.browser.ResolveOutputPath(v.Path, base)
}

func (v *VideoTimelapse) GetOutputFullPathInDir(outputDir, base string) (string, error) {
	if strings.TrimSpace(outputDir) == "" {
		return v.GetOutputFullPath(base), nil
	}
	return v.browser.ResolveDirOutputPath(outputDir, base)
}

func (v *VideoTimelapse) SourcePaths() []string {
	if v.absPath == "" {
		return nil
	}
	return []string{v.absPath}
}

func (v *VideoTimelapse) ensureProbed(ctx context.Context) error {
	v.probeMu.Lock()
	defer v.probeMu.Unlock()
	if v.Probed && v.Width > 0 && v.Height > 0 && v.Count > 0 {
		return nil
	}
	meta, err := v.browser.probeVideo(ctx, v.absPath, v.FileSize, v.modTime)
	if err != nil {
		return err
	}
	v.applyMetaLocked(meta)
	return nil
}

func (v *VideoTimelapse) applyMeta(meta *VideoMeta) {
	v.probeMu.Lock()
	defer v.probeMu.Unlock()
	v.applyMetaLocked(meta)
}

func (v *VideoTimelapse) applyMetaLocked(meta *VideoMeta) {
	if meta == nil {
		return
	}
	v.DurationSec = meta.DurationSec
	v.SourceFPS = meta.SourceFPS
	v.Width = meta.Width
	v.Height = meta.Height
	v.VideoCodec = meta.VideoCodec
	v.Count = meta.FrameCount
	v.Probed = true
}

func (v *VideoTimelapse) ImageCount() int {
	if !v.Probed {
		_ = v.ensureProbed(context.Background())
	}
	return v.Count
}

func (v *VideoTimelapse) FrameDimensions(ctx context.Context) (int, int, error) {
	if err := v.ensureProbed(ctx); err != nil {
		return 0, 0, err
	}
	return v.Width, v.Height, nil
}

func (v *VideoTimelapse) View() *TimelapseView {
	if !v.Probed {
		_ = v.ensureProbed(context.Background())
	}
	return &TimelapseView{
		Kind:           KindVideo,
		OutputPath:     v.ParentPath,
		Count:          v.Count,
		DurationString: toDuration(v),
		DurationSec:    v.DurationSec,
		SourceFPS:      v.SourceFPS,
		Width:          v.Width,
		Height:         v.Height,
		VideoCodec:     v.VideoCodec,
		ExistingFiles:  existingOutputFiles(v.GetOutputFullPath("")),
	}
}

// timestampForIndex maps a 0-based source frame index to its timestamp in seconds,
// clamped safely within the playable video duration.
func (v *VideoTimelapse) timestampForIndex(idx int) float64 {
	if v.SourceFPS <= 0 || idx <= 0 {
		return 0
	}
	t := float64(idx) / v.SourceFPS
	maxT := v.DurationSec - 0.5/v.SourceFPS
	if maxT < 0 {
		maxT = 0
	}
	if t > maxT {
		t = maxT
	}
	if t < 0 {
		return 0
	}
	return t
}

func formatFFmpegTime(sec float64) string {
	if sec < 0 {
		sec = 0
	}
	return strconv.FormatFloat(sec, 'f', 6, 64)
}

func scaledEvenDims(w, h, maxDim int) (int, int) {
	if w <= 0 || h <= 0 {
		return 2, 2
	}
	outW, outH := w, h
	if maxDim > 0 && (w > maxDim || h > maxDim) {
		if w >= h {
			outW = maxDim
			outH = int(math.Round(float64(h) * float64(maxDim) / float64(w)))
		} else {
			outH = maxDim
			outW = int(math.Round(float64(w) * float64(maxDim) / float64(h)))
		}
	}
	// Round to even >= 2 for FFmpeg scale / rawvideo alignment.
	outW = (outW / 2) * 2
	outH = (outH / 2) * 2
	if outW < 2 {
		outW = 2
	}
	if outH < 2 {
		outH = 2
	}
	return outW, outH
}

// tailBuffer captures the last maxBytes written so FFmpeg stderr diagnostics are
// preserved without unbounded memory growth or pipe stalls.
type tailBuffer struct {
	mu       sync.Mutex
	buf      []byte
	maxBytes int
}

func newTailBuffer(maxBytes int) *tailBuffer {
	return &tailBuffer{maxBytes: maxBytes}
}

func (b *tailBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(p) >= b.maxBytes {
		b.buf = append(b.buf[:0], p[len(p)-b.maxBytes:]...)
		return len(p), nil
	}
	b.buf = append(b.buf, p...)
	if len(b.buf) > b.maxBytes {
		b.buf = append(b.buf[:0], b.buf[len(b.buf)-b.maxBytes:]...)
	}
	return len(p), nil
}

func (b *tailBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return strings.TrimSpace(string(b.buf))
}

func readExactRGBAFrame(r io.Reader, w, h int) (*image.RGBA, error) {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	n, err := io.ReadFull(r, img.Pix)
	if err == io.EOF && n == 0 {
		return nil, io.EOF
	}
	if err != nil {
		return nil, err
	}
	return img, nil
}

// decodeSingleVideoFrameRGBA seeks to timestamp sec and decodes a single RGBA
// frame at (outW, outH). If outW/outH differ from the video's native dimensions,
// FFmpeg performs fast bilinear downscaling before piping raw RGBA.
func (v *VideoTimelapse) decodeSingleVideoFrameRGBA(ctx context.Context, ffmpegBin string, sec float64, outW, outH int) (*image.RGBA, error) {
	fctx, cancel := context.WithTimeout(ctx, singleFrameTimeout)
	defer cancel()

	runSeek := func(ts float64) (*image.RGBA, error) {
		args := []string{"-hide_banner", "-loglevel", "error"}
		if ts > 0 {
			args = append(args, "-ss", formatFFmpegTime(ts))
		}
		args = append(args, "-i", v.absPath, "-frames:v", "1")
		if outW != v.Width || outH != v.Height {
			args = append(args, "-vf", fmt.Sprintf("scale=%d:%d:flags=fast_bilinear", outW, outH))
		}
		args = append(args, "-f", "rawvideo", "-pix_fmt", "rgba", "-")

		cmd := exec.CommandContext(fctx, ffmpegBin, args...)
		util.ConfigureSubprocess(cmd)
		stderr := newTailBuffer(4096)
		cmd.Stderr = stderr
		stdout, err := cmd.StdoutPipe()
		if err != nil {
			return nil, err
		}
		if err := cmd.Start(); err != nil {
			return nil, err
		}

		img, readErr := readExactRGBAFrame(stdout, outW, outH)
		_, _ = io.Copy(io.Discard, stdout)
		waitErr := cmd.Wait()
		if fctx.Err() != nil {
			return nil, fctx.Err()
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				return nil, io.EOF
			}
			if waitErr != nil && stderr.String() != "" {
				return nil, fmt.Errorf("ffmpeg decode failed: %s", stderr.String())
			}
			return nil, readErr
		}
		if waitErr != nil {
			return nil, fmt.Errorf("ffmpeg decode failed: %w (%s)", waitErr, stderr.String())
		}
		return img, nil
	}

	img, err := runSeek(sec)
	if errors.Is(err, io.EOF) && sec > 0.25 {
		// Near-EOF seeks on B-frame/VFR containers can occasionally return 0
		// frames; retry slightly earlier before giving up.
		retry := sec - 0.25
		if retry < 0 {
			retry = 0
		}
		return runSeek(retry)
	}
	return img, err
}

func (v *VideoTimelapse) OpenFrameStream(ctx context.Context, opts FrameStreamOptions) (<-chan *image.RGBA, chan error) {
	imagec := make(chan *image.RGBA)
	errc := make(chan error, 1)

	go func() {
		defer close(imagec)
		defer close(errc)

		if err := v.ensureProbed(ctx); err != nil {
			errc <- err
			return
		}
		ffmpegBin, err := util.LocateFFmpeg()
		if err != nil {
			errc <- err
			return
		}

		start := opts.StartFrame
		if start < 0 {
			start = 0
		}
		if start >= v.Count {
			start = v.Count - 1
		}
		end := opts.EndFrame
		if end <= 0 || end >= v.Count {
			end = v.Count - 1
		}
		if end < start {
			return
		}

		skip := opts.Skip
		if skip < 1 {
			skip = 1
		}

		var stepSec float64
		if opts.ExtractIntervalSec > 0 {
			stepSec = opts.ExtractIntervalSec
		} else if v.SourceFPS > 0 {
			stepSec = float64(skip) / v.SourceFPS
		}

		if stepSec >= sparseSeekThresholdSec {
			if err := v.streamSparseSeeks(ctx, ffmpegBin, start, end, skip, opts.ExtractIntervalSec, imagec); err != nil && ctx.Err() == nil {
				errc <- err
			}
			return
		}

		if err := v.streamDenseFFmpeg(ctx, ffmpegBin, start, end, skip, opts.ExtractIntervalSec, imagec); err != nil && ctx.Err() == nil {
			errc <- err
		}
	}()

	return imagec, errc
}

func (v *VideoTimelapse) streamDenseFFmpeg(ctx context.Context, ffmpegBin string, start, end, skip int, intervalSec float64, imagec chan<- *image.RGBA) error {
	startSec := v.timestampForIndex(start)
	// End is inclusive of end frame; add one full source frame period.
	endSec := v.DurationSec
	if v.SourceFPS > 0 && end < v.Count-1 {
		endSec = float64(end+1) / v.SourceFPS
		if endSec > v.DurationSec {
			endSec = v.DurationSec
		}
	}
	durSec := endSec - startSec
	if durSec <= 0 {
		durSec = 1.0 / math.Max(1, v.SourceFPS)
	}

	args := []string{"-hide_banner", "-loglevel", "error"}
	if start > 0 && startSec > 0 {
		args = append(args, "-ss", formatFFmpegTime(startSec))
	}
	args = append(args, "-i", v.absPath)
	if end < v.Count-1 || start > 0 {
		args = append(args, "-t", formatFFmpegTime(durSec))
	}

	if intervalSec > 0 {
		rate := 1.0 / intervalSec
		vf := fmt.Sprintf("fps=fps=%s:start_time=0:round=down", strconv.FormatFloat(rate, 'g', 10, 64))
		args = append(args, "-vf", vf)
	} else if skip > 1 {
		args = append(args, "-vf", fmt.Sprintf("select=not(mod(n\\,%d))", skip), "-fps_mode", "passthrough")
	} else {
		args = append(args, "-fps_mode", "passthrough")
	}

	args = append(args, "-f", "rawvideo", "-pix_fmt", "rgba", "-")

	cmd := exec.CommandContext(ctx, ffmpegBin, args...)
	util.ConfigureSubprocess(cmd)
	stderr := newTailBuffer(4096)
	cmd.Stderr = stderr
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}

	var readErr error
	for {
		img, err := readExactRGBAFrame(stdout, v.Width, v.Height)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			readErr = err
			break
		}
		select {
		case <-ctx.Done():
			_ = stdout.Close()
			_ = cmd.Wait()
			return ctx.Err()
		case imagec <- img:
		}
	}

	_ = stdout.Close()
	waitErr := cmd.Wait()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if readErr != nil {
		if stderr.String() != "" {
			return fmt.Errorf("video decode error: %w (%s)", readErr, stderr.String())
		}
		return readErr
	}
	if waitErr != nil {
		return fmt.Errorf("ffmpeg video decode failed: %w (%s)", waitErr, stderr.String())
	}
	return nil
}

func (v *VideoTimelapse) buildTimestamps(start, end, skip int, intervalSec float64) []float64 {
	var ts []float64
	if intervalSec > 0 {
		startSec := v.timestampForIndex(start)
		endSec := v.DurationSec
		if v.SourceFPS > 0 && end < v.Count-1 {
			endSec = float64(end) / v.SourceFPS
			if endSec > v.DurationSec {
				endSec = v.DurationSec
			}
		}
		maxT := v.DurationSec - 0.5/math.Max(1, v.SourceFPS)
		if maxT < 0 {
			maxT = 0
		}
		for k := 0; ; k++ {
			t := startSec + float64(k)*intervalSec
			if t > endSec+1e-6 || (k > 0 && t > maxT+1e-6) {
				break
			}
			if t > maxT {
				t = maxT
			}
			ts = append(ts, t)
		}
		if len(ts) == 0 {
			ts = append(ts, startSec)
		}
		return ts
	}

	if skip < 1 {
		skip = 1
	}
	for i := start; i <= end; i += skip {
		ts = append(ts, v.timestampForIndex(i))
	}
	return ts
}

func (v *VideoTimelapse) streamSparseSeeks(ctx context.Context, ffmpegBin string, start, end, skip int, intervalSec float64, imagec chan<- *image.RGBA) error {
	timestamps := v.buildTimestamps(start, end, skip, intervalSec)
	if len(timestamps) == 0 {
		return nil
	}

	workers := runtime.GOMAXPROCS(0)
	if workers > 4 {
		workers = 4
	}
	if workers > len(timestamps) {
		workers = len(timestamps)
	}
	if workers < 1 {
		workers = 1
	}

	// Preserve strict chronological order while bounding in-flight memory to at
	// most 2 * workers decoded frames.
	type slotResult struct {
		img *image.RGBA
		err error
	}
	type seekJob struct {
		ts   float64
		resp chan slotResult
	}

	workCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	jobs := make(chan seekJob, workers)
	order := make(chan chan slotResult, workers*2)

	var wg sync.WaitGroup
	for wi := 0; wi < workers; wi++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-workCtx.Done():
					return
				case job, ok := <-jobs:
					if !ok {
						return
					}
					img, err := v.decodeSingleVideoFrameRGBA(workCtx, ffmpegBin, job.ts, v.Width, v.Height)
					job.resp <- slotResult{img: img, err: err}
				}
			}
		}()
	}

	// Producer pushes jobs with bounded lookahead via `order` capacity.
	go func() {
		defer close(jobs)
		defer close(order)
		for _, ts := range timestamps {
			ch := make(chan slotResult, 1)
			select {
			case <-workCtx.Done():
				return
			case order <- ch:
			}
			select {
			case <-workCtx.Done():
				return
			case jobs <- seekJob{ts: ts, resp: ch}:
			}
		}
	}()

	var firstErr error
	for ch := range order {
		select {
		case <-workCtx.Done():
			cancel()
			wg.Wait()
			return ctx.Err()
		case res := <-ch:
			if res.err != nil {
				if errors.Is(res.err, io.EOF) {
					// Clean end-of-file near the tail of VFR/B-frame video.
					continue
				}
				firstErr = res.err
				cancel()
				break
			}
			select {
			case <-workCtx.Done():
				cancel()
				wg.Wait()
				return ctx.Err()
			case imagec <- res.img:
			}
		}
		if firstErr != nil {
			break
		}
	}

	cancel()
	wg.Wait()
	return firstErr
}

// WriteFrameJPEG extracts a single JPEG frame from the video at source index idx.
// Thumbnails (thumb=true) are cached in a bounded in-memory LRU cache on FileBrowser.
func (v *VideoTimelapse) WriteFrameJPEG(ctx context.Context, idx int, thumb bool, w io.Writer) error {
	if err := v.ensureProbed(ctx); err != nil {
		return err
	}
	if idx < 0 || idx >= v.Count {
		return fmt.Errorf("index out of timelapse range %d to %d", 0, v.Count-1)
	}

	cacheKey := fmt.Sprintf("%s|%d|%d|%d|%v", v.absPath, v.FileSize, v.modTime, idx, thumb)
	if thumb && v.browser != nil && v.browser.videoThumbCache != nil {
		if data, ok := v.browser.videoThumbCache.get(cacheKey); ok {
			_, err := w.Write(data)
			return err
		}
	}

	ffmpegBin, err := util.LocateFFmpeg()
	if err != nil {
		return err
	}

	ts := v.timestampForIndex(idx)
	data, err := v.extractJPEGAt(ctx, ffmpegBin, ts, thumb)
	if err != nil && ts > 0.25 {
		// Retry slightly earlier if seeking right at EOF yielded 0 bytes.
		retryTs := ts - 0.25
		if retryTs < 0 {
			retryTs = 0
		}
		if retryData, retryErr := v.extractJPEGAt(ctx, ffmpegBin, retryTs, thumb); retryErr == nil {
			data = retryData
			err = nil
		}
	}
	if err != nil {
		return err
	}

	if thumb && v.browser != nil && v.browser.videoThumbCache != nil {
		v.browser.videoThumbCache.put(cacheKey, data)
	}
	_, err = w.Write(data)
	return err
}

func (v *VideoTimelapse) extractJPEGAt(ctx context.Context, ffmpegBin string, sec float64, thumb bool) ([]byte, error) {
	fctx, cancel := context.WithTimeout(ctx, singleFrameTimeout)
	defer cancel()

	args := []string{"-hide_banner", "-loglevel", "error"}
	if sec > 0 {
		args = append(args, "-ss", formatFFmpegTime(sec))
	}
	args = append(args, "-i", v.absPath, "-frames:v", "1")
	if thumb {
		args = append(args,
			"-vf", fmt.Sprintf("scale='min(%d,iw)':'min(%d,ih)':force_original_aspect_ratio=decrease", ThumbSize, ThumbSize),
			"-q:v", "4",
		)
	} else {
		args = append(args, "-q:v", "2")
	}
	args = append(args, "-f", "image2pipe", "-vcodec", "mjpeg", "-")

	cmd := exec.CommandContext(fctx, ffmpegBin, args...)
	util.ConfigureSubprocess(cmd)
	var stdout bytes.Buffer
	stderr := newTailBuffer(4096)
	cmd.Stdout = &stdout
	cmd.Stderr = stderr

	if err := cmd.Run(); err != nil {
		if fctx.Err() != nil {
			return nil, fctx.Err()
		}
		if stderr.String() != "" {
			return nil, fmt.Errorf("ffmpeg frame extract failed: %s", stderr.String())
		}
		return nil, err
	}
	if stdout.Len() == 0 {
		return nil, io.EOF
	}
	return stdout.Bytes(), nil
}

// DecodePreviewFrames decodes the requested source frame indices downscaled to
// fit within maxDim. When indices span a short contiguous time range with uniform
// spacing, a single FFmpeg pass decodes all frames at once for sub-second speed;
// otherwise a bounded parallel seek pool is used.
func (v *VideoTimelapse) DecodePreviewFrames(ctx context.Context, indices []int, maxDim int) ([]*image.RGBA, error) {
	if len(indices) == 0 {
		return nil, nil
	}
	if err := v.ensureProbed(ctx); err != nil {
		return nil, err
	}
	ffmpegBin, err := util.LocateFFmpeg()
	if err != nil {
		return nil, err
	}

	outW, outH := scaledEvenDims(v.Width, v.Height, maxDim)

	// Fast single-pass batch decode when decoding >= 3 uniformly spaced frames
	// within a short (<= 20s) dense span.
	if len(indices) >= 3 && v.SourceFPS > 0 {
		delta := indices[1] - indices[0]
		uniform := delta > 0
		for i := 2; i < len(indices); i++ {
			if indices[i]-indices[i-1] != delta {
				uniform = false
				break
			}
		}
		stepSec := float64(delta) / v.SourceFPS
		spanSec := float64(indices[len(indices)-1]-indices[0]) / v.SourceFPS
		if uniform && stepSec < 2.5 && spanSec <= 20.0 {
			if batch, err := v.decodePreviewBatch(ctx, ffmpegBin, indices, delta, outW, outH); err == nil && len(batch) == len(indices) {
				return batch, nil
			}
			// Fall back to parallel seek on any batch mismatch.
		}
	}

	// Parallel keyframe-seeking decode.
	results := make([]*image.RGBA, len(indices))
	workers := runtime.GOMAXPROCS(0)
	if workers > 4 {
		workers = 4
	}
	if workers > len(indices) {
		workers = len(indices)
	}
	if workers < 1 {
		workers = 1
	}

	type job struct {
		slot int
		idx  int
	}
	jobCh := make(chan job, len(indices))
	for i, idx := range indices {
		jobCh <- job{slot: i, idx: idx}
	}
	close(jobCh)

	workCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	var (
		wg       sync.WaitGroup
		errMu    sync.Mutex
		firstErr error
	)
	for wi := 0; wi < workers; wi++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range jobCh {
				if workCtx.Err() != nil {
					return
				}
				ts := v.timestampForIndex(j.idx)
				img, err := v.decodeSingleVideoFrameRGBA(workCtx, ffmpegBin, ts, outW, outH)
				if err != nil {
					errMu.Lock()
					if firstErr == nil {
						firstErr = err
					}
					errMu.Unlock()
					cancel()
					return
				}
				results[j.slot] = img
			}
		}()
	}
	wg.Wait()
	if firstErr != nil {
		return nil, firstErr
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return results, nil
}

func (v *VideoTimelapse) decodePreviewBatch(ctx context.Context, ffmpegBin string, indices []int, delta, outW, outH int) ([]*image.RGBA, error) {
	startSec := v.timestampForIndex(indices[0])
	stepSec := float64(delta) / v.SourceFPS
	durSec := float64(len(indices))*stepSec + 0.5/v.SourceFPS

	args := []string{"-hide_banner", "-loglevel", "error"}
	if indices[0] > 0 && startSec > 0 {
		args = append(args, "-ss", formatFFmpegTime(startSec))
	}
	args = append(args, "-i", v.absPath, "-t", formatFFmpegTime(durSec))

	var filters []string
	if delta == 1 {
		// Keep every frame in range.
	} else {
		rate := 1.0 / stepSec
		filters = append(filters, fmt.Sprintf("fps=fps=%s:start_time=0:round=down", strconv.FormatFloat(rate, 'g', 10, 64)))
	}
	if outW != v.Width || outH != v.Height {
		filters = append(filters, fmt.Sprintf("scale=%d:%d:flags=fast_bilinear", outW, outH))
	}
	if len(filters) > 0 {
		args = append(args, "-vf", strings.Join(filters, ","))
	}
	if delta == 1 {
		args = append(args, "-fps_mode", "passthrough")
	}
	args = append(args, "-frames:v", strconv.Itoa(len(indices)), "-f", "rawvideo", "-pix_fmt", "rgba", "-")

	cmd := exec.CommandContext(ctx, ffmpegBin, args...)
	util.ConfigureSubprocess(cmd)
	stderr := newTailBuffer(4096)
	cmd.Stderr = stderr
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}

	frames := make([]*image.RGBA, 0, len(indices))
	for len(frames) < len(indices) {
		img, err := readExactRGBAFrame(stdout, outW, outH)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			_ = stdout.Close()
			_ = cmd.Wait()
			return nil, err
		}
		frames = append(frames, img)
	}
	_, _ = io.Copy(io.Discard, stdout)
	if err := cmd.Wait(); err != nil {
		return nil, err
	}
	return frames, nil
}

// byteLRUCache is a bounded thread-safe byte-slice LRU cache used for video thumbnails.
type byteLRUCache struct {
	mu       sync.Mutex
	maxBytes int64
	curBytes int64
	ll       *list.List
	items    map[string]*list.Element
}

type byteCacheEntry struct {
	key  string
	data []byte
}

func newByteLRUCache(maxBytes int64) *byteLRUCache {
	return &byteLRUCache{
		maxBytes: maxBytes,
		ll:       list.New(),
		items:    make(map[string]*list.Element),
	}
}

func (c *byteLRUCache) get(key string) ([]byte, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	el, ok := c.items[key]
	if !ok {
		return nil, false
	}
	c.ll.MoveToFront(el)
	return el.Value.(*byteCacheEntry).data, true
}

func (c *byteLRUCache) put(key string, data []byte) {
	if len(data) == 0 || int64(len(data)) > c.maxBytes {
		return
	}
	cp := make([]byte, len(data))
	copy(cp, data)

	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.items[key]; ok {
		old := el.Value.(*byteCacheEntry)
		c.curBytes -= int64(len(old.data))
		old.data = cp
		c.curBytes += int64(len(cp))
		c.ll.MoveToFront(el)
	} else {
		el := c.ll.PushFront(&byteCacheEntry{key: key, data: cp})
		c.items[key] = el
		c.curBytes += int64(len(cp))
	}
	for c.curBytes > c.maxBytes && c.ll.Len() > 1 {
		tail := c.ll.Back()
		if tail == nil {
			break
		}
		ev := tail.Value.(*byteCacheEntry)
		delete(c.items, ev.key)
		c.curBytes -= int64(len(ev.data))
		c.ll.Remove(tail)
	}
}

// isRenderedOutputVideo reports whether a video filename has a sibling "<name>.log"
// file in dirEntries (indicating it was generated by Timelapse Queue).
func isRenderedOutputVideo(name string, entryNames map[string]bool) bool {
	return entryNames[strings.ToLower(name+".log")]
}

// statEntry extracts file size and modtime from an os.DirEntry if available.
func statEntry(entry os.DirEntry, absPath string) (int64, int64) {
	if entry != nil {
		if info, err := entry.Info(); err == nil {
			return info.Size(), info.ModTime().UnixNano()
		}
	}
	if info, err := os.Stat(absPath); err == nil {
		return info.Size(), info.ModTime().UnixNano()
	}
	return 0, 0
}
