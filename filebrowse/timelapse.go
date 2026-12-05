package filebrowse

import (
	"context"
	"fmt"
	"image"
	stdjpeg "image/jpeg"
	"io"
	"os"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/nfnt/resize"
	"github.com/pixiv/go-libjpeg/jpeg"
)

const (
	KindImages = "images"
	KindVideo  = "video"
	KindMixed  = "mixed"
)

// FrameStreamOptions configures frame extraction from an ITimelapse source.
type FrameStreamOptions struct {
	StartFrame         int
	EndFrame           int
	Skip               int     // Frame step (>= 1) when ExtractIntervalSec == 0.
	ExtractIntervalSec float64 // Time step in seconds (> 0 for time-based video extraction).
}

// ITimelapse is a source-agnostic timelapse interface implemented by JPEG
// sequences (Timelapse), single video files (VideoTimelapse), and multi-part
// combinations (MultipartTimelapse).
type ITimelapse interface {
	// TimelapseName is the human-readable name of this timelapse.
	TimelapseName() string
	// Kind returns "images", "video", or "mixed".
	Kind() string
	// ImagePath is the relative path used for /image and /timelapse URLs.
	ImagePath() string
	// GetPathForIndex returns the on-disk file path backing source frame idx.
	GetPathForIndex(idx int) string
	// GetOutputFullPath resolves an output filename alongside this source.
	GetOutputFullPath(base string) string
	// GetOutputFullPathInDir resolves an output filename inside outputDir
	// (an API-relative directory path), or alongside this source when outputDir is empty.
	GetOutputFullPathInDir(outputDir, base string) (string, error)
	// SourcePaths returns absolute on-disk paths of source video files so
	// validation and deletion guards can ensure source inputs are never clobbered.
	SourcePaths() []string
	// ImageCount returns the total number of source frames.
	ImageCount() int
	// FrameDimensions returns the decoded (post-autorotate) width and height.
	FrameDimensions(ctx context.Context) (width, height int, err error)
	// OpenFrameStream streams decoded RGBA frames according to opts.
	OpenFrameStream(ctx context.Context, opts FrameStreamOptions) (<-chan *image.RGBA, chan error)
	// WriteFrameJPEG writes source frame idx encoded as JPEG to w.
	WriteFrameJPEG(ctx context.Context, idx int, thumb bool, w io.Writer) error
	// DecodePreviewFrames decodes the given source frame indices downscaled to
	// fit within maxDim, returning frames in the exact same order as indices.
	DecodePreviewFrames(ctx context.Context, indices []int, maxDim int) ([]*image.RGBA, error)
	// View returns the JSON-serializable metadata summary for /timelapse.
	View() *TimelapseView
}

type TimelapseView struct {
	Kind           string `json:"Kind,omitempty"`
	OutputPath     string
	Count          int
	DurationString string
	DurationSec    float64  `json:"DurationSec,omitempty"`
	SourceFPS      float64  `json:"SourceFPS,omitempty"`
	Width          int      `json:"Width,omitempty"`
	Height         int      `json:"Height,omitempty"`
	VideoCodec     string   `json:"VideoCodec,omitempty"`
	ExistingFiles  []string `json:"ExistingFiles,omitempty"`
}

// existingOutputFiles lists existing output filenames (mp4 videos and rename
// sequence outputs) in dir so the UI can avoid filename collisions.
func existingOutputFiles(dir string) []string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var out []string
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		lower := strings.ToLower(name)
		if strings.HasSuffix(lower, ".mp4") || strings.HasSuffix(lower, "000000.jpg") {
			out = append(out, name)
		}
	}
	return out
}

// Timelapse represents a sequence of JPEG images on disk.
type Timelapse struct {
	// The base name of the first image in the sequence.
	Name string
	// The path to the first image in the sequence, relative to the file browser
	// root. Useful to ID the timelapse.
	Path string
	// ParentPath is the path to the directory, relative to the file browser root.
	ParentPath string
	// The text component preceding the numbers.
	Prefix string
	// The file extension component.
	Ext string
	// NumLen is the string length of the number component.
	NumLen int
	// Count is the number of images in the sequence.
	Count int
	// Start is the index of the first timelapse.
	Start int
	// ModTime is the RFC3339 modification timestamp of the sequence (from its latest frame).
	ModTime string `json:"ModTime,omitempty"`
	// EstimatedSize is the approximate total byte size of all frames in the sequence.
	EstimatedSize int64 `json:"EstimatedSize,omitempty"`

	browser *FileBrowser
}

func toDuration(t ITimelapse) string {
	fps := 60
	dur := time.Second * time.Duration(t.ImageCount()) / time.Duration(fps)
	return dur.Truncate(100 * time.Millisecond).String()
}

func (t *Timelapse) TimelapseName() string {
	return t.Name
}

func (t *Timelapse) Kind() string {
	return KindImages
}

func (t *Timelapse) ImagePath() string {
	return t.Path
}

func (t *Timelapse) SourcePaths() []string {
	return nil
}

func (t *Timelapse) View() *TimelapseView {
	return &TimelapseView{
		Kind:           KindImages,
		OutputPath:     t.ParentPath,
		Count:          t.ImageCount(),
		DurationString: toDuration(t),
		ExistingFiles:  existingOutputFiles(t.GetOutputFullPath("")),
	}
}

// GetOutputFullPath returns a path that can be used for file output with the given basename.
func (t *Timelapse) GetOutputFullPath(base string) string {
	return t.browser.ResolveOutputPath(t.Path, base)
}

func (t *Timelapse) GetOutputFullPathInDir(outputDir, base string) (string, error) {
	if strings.TrimSpace(outputDir) == "" {
		return t.GetOutputFullPath(base), nil
	}
	return t.browser.ResolveDirOutputPath(outputDir, base)
}

func (t *Timelapse) ImageCount() int {
	return t.Count
}

func (t *Timelapse) GetPathForIndex(idx int) string {
	if idx < 0 || idx >= t.Count {
		panic("out of bounds")
	}
	basef := fmt.Sprintf("%s%%%02dd.%s", t.Prefix, t.NumLen, t.Ext)
	base := fmt.Sprintf(basef, t.Start+idx)
	return t.GetOutputFullPath(base)
}

func (t *Timelapse) FrameDimensions(ctx context.Context) (int, int, error) {
	if t.Count <= 0 {
		return 0, 0, fmt.Errorf("timelapse %q has no images", t.Name)
	}
	f, err := os.Open(t.GetPathForIndex(0))
	if err != nil {
		return 0, 0, err
	}
	defer f.Close()
	cfg, err := stdjpeg.DecodeConfig(f)
	if err != nil {
		return 0, 0, err
	}
	return cfg.Width, cfg.Height, nil
}

func getImage(path string) (*image.RGBA, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	// Requires libjpeg-turbo
	img, err := jpeg.DecodeIntoRGBA(f, &jpeg.DecoderOptions{})
	if err != nil {
		return nil, err
	}
	return img, nil
}

func (t *Timelapse) OpenFrameStream(ctx context.Context, opts FrameStreamOptions) (<-chan *image.RGBA, chan error) {
	skip := opts.Skip
	if skip < 1 {
		skip = 1
	}
	errc := make(chan error, 1)
	imagec := make(chan *image.RGBA)
	go func() {
		defer close(imagec)
		defer close(errc)
		for path := range ImagePaths(ctx, t, opts.StartFrame, opts.EndFrame, skip) {
			img, err := getImage(path)
			if err != nil {
				errc <- err
				return
			}
			select {
			case <-ctx.Done():
				return
			case imagec <- img:
			}
		}
	}()
	return imagec, errc
}

func (t *Timelapse) WriteFrameJPEG(ctx context.Context, idx int, thumb bool, w io.Writer) error {
	if idx < 0 || idx >= t.Count {
		return fmt.Errorf("index out of timelapse range %d to %d", 0, t.Count-1)
	}
	imf, err := os.Open(t.GetPathForIndex(idx))
	if err != nil {
		return err
	}
	defer imf.Close()

	if !thumb {
		_, err := io.Copy(w, imf)
		return err
	}

	r := image.Rectangle{
		Min: image.Point{X: 0, Y: 0},
		Max: image.Point{X: ThumbSize, Y: ThumbSize},
	}
	im, err := jpeg.Decode(imf, &jpeg.DecoderOptions{ScaleTarget: r})
	if err != nil {
		return err
	}

	im = resize.Thumbnail(ThumbSize, ThumbSize, im, resize.Bilinear)
	return jpeg.Encode(w, im, &jpeg.EncoderOptions{Quality: 90})
}

func decodeJPEGPreview(path string, maxDim int) (*image.RGBA, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	// Hardware DCT downscale via libjpeg-turbo (~3-5ms per 12MP JPEG).
	return jpeg.DecodeIntoRGBA(f, &jpeg.DecoderOptions{
		ScaleTarget: image.Rect(0, 0, maxDim, maxDim),
	})
}

func (t *Timelapse) DecodePreviewFrames(ctx context.Context, indices []int, maxDim int) ([]*image.RGBA, error) {
	if len(indices) == 0 {
		return nil, nil
	}
	results := make([]*image.RGBA, len(indices))
	workers := runtime.GOMAXPROCS(0)
	if workers > 8 {
		workers = 8
	}
	if workers > len(indices) {
		workers = len(indices)
	}
	if workers < 1 {
		workers = 1
	}

	type job struct {
		slot  int
		frame int
	}
	jobs := make(chan job, len(indices))
	for i, idx := range indices {
		jobs <- job{slot: i, frame: idx}
	}
	close(jobs)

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
			for j := range jobs {
				if workCtx.Err() != nil {
					return
				}
				img, err := decodeJPEGPreview(t.GetPathForIndex(j.frame), maxDim)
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

// ImagePaths produces a stream of paths for an image-sequence timelapse.
// Paths are absolute. Optionally supply non-zero start & end for bounded timelapse.
func ImagePaths(ctx context.Context, t ITimelapse, start, end, skip int) <-chan string {
	pathc := make(chan string)
	go func() {
		defer close(pathc)
		if skip < 1 {
			skip = 1
		}
		if end == 0 {
			end = t.ImageCount() - 1
		}
		for i := start; i <= end; i += skip {
			select {
			case <-ctx.Done():
				return
			case pathc <- t.GetPathForIndex(i):
			}
		}
	}()
	return pathc
}

// Images produces a stream of decoded RGBA images for any ITimelapse.
// Optionally supply non-zero start & end for bounded timelapse.
func Images(ctx context.Context, t ITimelapse, start, end, skip int) (<-chan *image.RGBA, chan error) {
	return t.OpenFrameStream(ctx, FrameStreamOptions{
		StartFrame: start,
		EndFrame:   end,
		Skip:       skip,
	})
}
