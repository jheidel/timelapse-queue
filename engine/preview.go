package engine

import (
	"container/list"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"math"
	"net/http"
	"strconv"
	"sync"
	"time"

	"timelapse-queue/filebrowse"
	"timelapse-queue/process"

	"github.com/nfnt/resize"
	"github.com/pixiv/go-libjpeg/jpeg"
	log "github.com/sirupsen/logrus"
)

const (
	previewMaxWidth      = 640
	previewDecodeTarget  = 1000
	previewMaxFrames     = 32
	previewCacheMaxBytes = 32 << 20 // 32 MiB bounded LRU cache
	previewJPEGQuality   = 85
	previewMaxConcurrent = 2
	previewTimeout       = 30 * time.Second
)

type previewRequest struct {
	Path               string
	X, Y               int
	Width, Height      int
	Rotate             int
	StartFrame         int
	EndFrame           int
	Skip               int
	ExtractIntervalSec float64
	PreviewFrame       int
	Stack              bool
	StackWindow        int
	StackSkipCount     int
	StackMode          string
	EffectParams       map[string]float64
	Deflicker          bool
	CompareOriginal    bool
}

type previewCacheKey struct {
	path   string
	x, y   int
	w, h   int
	rotate int
	frame  int
}

type previewCacheEntry struct {
	key   previewCacheKey
	w, h  int
	rgb   []byte // packed RGB24
	bytes int64
}

type previewFrameCache struct {
	mu       sync.Mutex
	maxBytes int64
	curBytes int64
	ll       *list.List
	items    map[previewCacheKey]*list.Element
}

func newPreviewFrameCache(maxBytes int64) *previewFrameCache {
	return &previewFrameCache{
		maxBytes: maxBytes,
		ll:       list.New(),
		items:    make(map[previewCacheKey]*list.Element),
	}
}

func (c *previewFrameCache) getRGBA(key previewCacheKey) (*image.RGBA, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	el, ok := c.items[key]
	if !ok {
		return nil, false
	}
	c.ll.MoveToFront(el)
	entry := el.Value.(*previewCacheEntry)
	img := image.NewRGBA(image.Rect(0, 0, entry.w, entry.h))
	di := 0
	for si := 0; si < len(entry.rgb); si += 3 {
		img.Pix[di] = entry.rgb[si]
		img.Pix[di+1] = entry.rgb[si+1]
		img.Pix[di+2] = entry.rgb[si+2]
		img.Pix[di+3] = 255
		di += 4
	}
	return img, true
}

func (c *previewFrameCache) putRGBA(key previewCacheKey, img *image.RGBA) {
	w, h := img.Rect.Dx(), img.Rect.Dy()
	if w <= 0 || h <= 0 {
		return
	}
	rgb := make([]byte, w*h*3)
	di := 0
	for y := 0; y < h; y++ {
		row := img.Pix[y*img.Stride : y*img.Stride+w*4]
		for si := 0; si < len(row); si += 4 {
			rgb[di] = row[si]
			rgb[di+1] = row[si+1]
			rgb[di+2] = row[si+2]
			di += 3
		}
	}
	size := int64(len(rgb))

	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.items[key]; ok {
		old := el.Value.(*previewCacheEntry)
		c.curBytes -= old.bytes
		old.w, old.h, old.rgb, old.bytes = w, h, rgb, size
		c.curBytes += size
		c.ll.MoveToFront(el)
	} else {
		entry := &previewCacheEntry{key: key, w: w, h: h, rgb: rgb, bytes: size}
		el := c.ll.PushFront(entry)
		c.items[key] = el
		c.curBytes += size
	}
	for c.curBytes > c.maxBytes && c.ll.Len() > 1 {
		tail := c.ll.Back()
		if tail == nil {
			break
		}
		ev := tail.Value.(*previewCacheEntry)
		delete(c.items, ev.key)
		c.curBytes -= ev.bytes
		c.ll.Remove(tail)
	}
}

// PreviewHandler serves sub-second low-resolution effect previews on POST /preview-effect.
type PreviewHandler struct {
	Browser *filebrowse.FileBrowser
	once    sync.Once
	cache   *previewFrameCache
	sem     chan struct{}
}

func (h *PreviewHandler) init() {
	h.once.Do(func() {
		h.cache = newPreviewFrameCache(previewCacheMaxBytes)
		h.sem = make(chan struct{}, previewMaxConcurrent)
	})
}

func (h *PreviewHandler) frameCache() *previewFrameCache {
	h.init()
	return h.cache
}

// cropAndResizePreviewFrame applies rotation, proportional full-res crop
// mapping, and preview downscaling to any decoded source frame (JPEG or video).
func cropAndResizePreviewFrame(img *image.RGBA, origW, origH int, req *previewRequest) *image.RGBA {
	if req.Rotate != 0 {
		rot := &process.Rotate{Degrees: req.Rotate}
		img = rot.Apply(img)
	}

	curW, curH := img.Rect.Dx(), img.Rect.Dy()
	rotOrig := process.SizeAfterRotate(image.Rect(0, 0, origW, origH), req.Rotate)
	refW, refH := rotOrig.Dx(), rotOrig.Dy()
	if refW <= 0 || refH <= 0 {
		refW, refH = curW, curH
	}

	if req.Width > 0 && req.Height > 0 {
		sx := float64(curW) / float64(refW)
		sy := float64(curH) / float64(refH)
		x0 := int(math.Round(float64(req.X) * sx))
		y0 := int(math.Round(float64(req.Y) * sy))
		x1 := int(math.Round(float64(req.X+req.Width) * sx))
		y1 := int(math.Round(float64(req.Y+req.Height) * sy))
		if x0 < 0 {
			x0 = 0
		}
		if y0 < 0 {
			y0 = 0
		}
		if x1 > curW {
			x1 = curW
		}
		if y1 > curH {
			y1 = curH
		}
		if x1-x0 >= 2 && y1-y0 >= 2 {
			sub := img.SubImage(image.Rect(x0, y0, x1, y1))
			if rgba, ok := sub.(*image.RGBA); ok {
				img = rgba
			}
		}
	}

	w, h := img.Rect.Dx(), img.Rect.Dy()
	if w > previewMaxWidth {
		targetW := previewMaxWidth
		targetH := int(math.Round(float64(h) * float64(targetW) / float64(w)))
		if targetH < 2 {
			targetH = 2
		}
		resized := resize.Resize(uint(targetW), uint(targetH), img, resize.Bilinear)
		if rgba, ok := resized.(*image.RGBA); ok {
			img = rgba
		}
	}
	return img
}

// buildPreviewSampleIndices computes up to previewMaxFrames source frame indices
// ending at targetIdx, along with the effective sampling step for scaling effect
// window parameters proportionally.
func buildPreviewSampleIndices(startFrame, endFrame, sourceSkip, targetIdx int, req *previewRequest) ([]int, int) {
	return buildPreviewSampleIndicesWithFPS(startFrame, endFrame, sourceSkip, 0, targetIdx, req)
}

func buildPreviewSampleIndicesWithFPS(startFrame, endFrame, sourceSkip int, sourceFPS float64, targetIdx int, req *previewRequest) ([]int, int) {
	if sourceSkip < 1 {
		sourceSkip = 1
	}

	// Enumerate valid source sequence frames up to targetIdx.
	var seq []int
	if req.ExtractIntervalSec > 0 && sourceFPS > 0 {
		stepFrames := req.ExtractIntervalSec * sourceFPS
		if stepFrames < 1 {
			stepFrames = 1
		}
		for k := 0; ; k++ {
			idx := startFrame + int(math.Round(float64(k)*stepFrames))
			if idx > targetIdx || idx > endFrame {
				break
			}
			if len(seq) == 0 || seq[len(seq)-1] != idx {
				seq = append(seq, idx)
			}
		}
	} else {
		for i := startFrame; i <= targetIdx && i <= endFrame; i += sourceSkip {
			seq = append(seq, i)
		}
	}
	if len(seq) == 0 {
		return []int{targetIdx}, 1
	}
	if req.CompareOriginal || (!req.Stack && !req.Deflicker) {
		return []int{seq[len(seq)-1]}, 1
	}

	needed := len(seq)
	if !req.Stack && req.Deflicker {
		if 20 < needed {
			needed = 20
		}
	} else {
		switch req.StackMode {
		case process.EffectLighten, process.EffectDarken, process.EffectLumaLighten, process.EffectLumaDarken:
			if req.StackWindow > 0 && req.StackWindow < needed {
				needed = req.StackWindow
			}
		case process.EffectCometLighten, process.EffectCometDarken:
			w := req.StackWindow
			if w < 2 {
				w = 60
			}
			hist := int(math.Ceil(float64(w) * 1.5))
			if hist < needed {
				needed = hist
			}
		case process.EffectMotionBlurEMA:
			w := req.StackWindow
			if w < 2 {
				w = 12
			}
			hist := w * 2
			if hist < needed {
				needed = hist
			}
		case process.EffectMotionBlurAvg:
			w := req.StackWindow
			if w < 2 {
				w = 12
			}
			if w < needed {
				needed = w
			}
		case process.EffectCrowdEraser:
			if 32 < needed {
				needed = 32
			}
		case process.EffectAdditiveGlow, process.EffectMotionGlow:
			w := req.StackWindow
			if w < 2 {
				w = 40
			}
			hist := int(math.Ceil(float64(w) * 1.5))
			if hist < needed {
				needed = hist
			}
		case process.EffectChromaticEcho:
			off := req.StackWindow
			if off < 1 {
				off = 8
			}
			hist := 2*off + 1
			if hist < needed {
				needed = hist
			}
		case process.EffectSlitScan:
			span := req.StackWindow
			if span < 2 {
				span = 60
			}
			if span < needed {
				needed = span
			}
		case process.EffectChronoEcho:
			sp := req.StackWindow
			if sp < 2 {
				sp = 12
			}
			count := int(math.Round(req.EffectParams["echo_count"]))
			if count < 2 || count > 7 {
				count = 5
			}
			hist := count*sp + 1
			if hist < needed {
				needed = hist
			}
		}
	}

	window := seq[len(seq)-needed:]
	if len(window) <= previewMaxFrames {
		return window, 1
	}

	step := (len(window) + previewMaxFrames - 1) / previewMaxFrames
	var sampled []int
	for i := len(window) - 1; i >= 0; i -= step {
		sampled = append(sampled, window[i])
	}
	for l, r := 0, len(sampled)-1; l < r; l, r = l+1, r-1 {
		sampled[l], sampled[r] = sampled[r], sampled[l]
	}
	return sampled, step
}

func (h *PreviewHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	if r.Method != http.MethodPost {
		http.Error(w, "Requires POST", http.StatusBadRequest)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), previewTimeout)
	defer cancel()

	h.init()
	select {
	case h.sem <- struct{}{}:
		defer func() { <-h.sem }()
	case <-ctx.Done():
		return
	}

	if err := r.ParseForm(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	req := &previewRequest{}
	if err := json.Unmarshal([]byte(r.Form.Get("request")), req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	t, err := h.Browser.GetTimelapse(req.Path)
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}
	count := t.ImageCount()
	if count <= 0 {
		http.Error(w, "timelapse has no images", http.StatusBadRequest)
		return
	}

	if req.StartFrame < 0 {
		req.StartFrame = 0
	}
	if req.StartFrame >= count {
		req.StartFrame = count - 1
	}
	if req.EndFrame <= 0 || req.EndFrame >= count {
		req.EndFrame = count - 1
	}
	if req.EndFrame < req.StartFrame {
		req.EndFrame = req.StartFrame
	}
	if req.Skip < 1 {
		req.Skip = 1
	}
	target := req.PreviewFrame
	if target < req.StartFrame {
		target = req.StartFrame
	}
	if target > req.EndFrame {
		target = req.EndFrame
	}
	if req.Stack && !req.CompareOriginal {
		if req.StackMode == "" {
			req.StackMode = process.EffectLighten
		}
		if !process.IsValidEffectMode(req.StackMode) {
			http.Error(w, fmt.Sprintf("invalid stack mode %q", req.StackMode), http.StatusBadRequest)
			return
		}
	}

	var sourceFPS float64
	if req.ExtractIntervalSec > 0 {
		sourceFPS = t.View().SourceFPS
	}
	indices, sampleStep := buildPreviewSampleIndicesWithFPS(req.StartFrame, req.EndFrame, req.Skip, sourceFPS, target, req)

	origW, origH, err := t.FrameDimensions(ctx)
	if err != nil {
		http.Error(w, fmt.Sprintf("failed to inspect source media: %v", err), http.StatusInternalServerError)
		return
	}

	// Load preview frames from LRU cache, batch-decoding any cache misses via ITimelapse.
	cache := h.frameCache()
	frames := make([]*image.RGBA, len(indices))
	type missMeta struct {
		slot int
		key  previewCacheKey
	}
	var misses []missMeta
	var missIndices []int
	cacheHits := 0
	for i, idx := range indices {
		key := previewCacheKey{
			path:   req.Path,
			x:      req.X,
			y:      req.Y,
			w:      req.Width,
			h:      req.Height,
			rotate: req.Rotate,
			frame:  idx,
		}
		if cached, ok := cache.getRGBA(key); ok {
			frames[i] = cached
			cacheHits++
		} else {
			misses = append(misses, missMeta{slot: i, key: key})
			missIndices = append(missIndices, idx)
		}
	}

	if len(missIndices) > 0 {
		decoded, decErr := t.DecodePreviewFrames(ctx, missIndices, previewDecodeTarget)
		if decErr != nil {
			if r.Context().Err() == nil {
				http.Error(w, fmt.Sprintf("preview decode failed: %v", decErr), http.StatusInternalServerError)
			}
			return
		}
		if ctx.Err() != nil {
			return
		}
		for i, m := range misses {
			cropped := cropAndResizePreviewFrame(decoded[i], origW, origH, req)
			cache.putRGBA(m.key, cropped)
			frames[m.slot] = cropped
		}
	}

	var result *image.RGBA
	if req.CompareOriginal || (!req.Stack && !req.Deflicker) || len(frames) == 1 {
		result = frames[len(frames)-1]
	} else {
		var eff process.TemporalEffect
		if req.Stack {
			effWin := req.StackWindow
			effSkip := req.StackSkipCount
			if sampleStep > 1 {
				if effWin > 0 {
					effWin = int(math.Round(float64(effWin) / float64(sampleStep)))
					minW := 2
					if req.StackMode == process.EffectChromaticEcho {
						minW = 1
					}
					if effWin < minW {
						effWin = minW
					}
				}
				if effSkip > 1 {
					effSkip = int(math.Round(float64(effSkip) / float64(sampleStep)))
				}
			}
			var err error
			eff, err = process.BuildEffect(process.EffectConfig{
				Mode:   req.StackMode,
				Window: effWin,
				Skip:   effSkip,
				Params: req.EffectParams,
			})
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
		}

		effCtx, effCancel := context.WithCancel(ctx)
		defer effCancel()
		inc := make(chan *image.RGBA)
		errc := make(chan error, 1)
		var stageOut <-chan *image.RGBA = inc
		if req.Deflicker {
			stageOut, _ = process.NewDeflicker().Process(effCtx, stageOut, errc)
		}
		if eff != nil {
			stageOut, _ = eff.Process(effCtx, stageOut, errc)
		}
		outc := stageOut
		var feedWg sync.WaitGroup
		feedWg.Add(1)
		go func() {
			defer feedWg.Done()
			defer close(inc)
			for _, f := range frames {
				select {
				case <-effCtx.Done():
					return
				case inc <- f:
				}
			}
		}()

		wantIdx := len(frames) - 1
		gotIdx := 0
	drainLoop:
		for {
			select {
			case <-effCtx.Done():
				break drainLoop
			case out, ok := <-outc:
				if !ok {
					break drainLoop
				}
				if gotIdx == wantIdx {
					result = out
					effCancel()
					break drainLoop
				}
				gotIdx++
			}
		}
		effCancel()
		for range outc {
		}
		feedWg.Wait()

		if ctx.Err() != nil {
			return
		}
		if result == nil {
			result = frames[len(frames)-1]
		}
	}

	if ctx.Err() != nil {
		return
	}

	elapsedMs := time.Since(start).Milliseconds()
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Preview-Ms", strconv.FormatInt(elapsedMs, 10))
	w.Header().Set("X-Preview-Frame", strconv.Itoa(indices[len(indices)-1]))
	w.Header().Set("X-Preview-Frames-Used", strconv.Itoa(len(frames)))
	w.Header().Set("X-Preview-Cache-Hits", strconv.Itoa(cacheHits))

	if err := jpeg.Encode(w, result, &jpeg.EncoderOptions{Quality: previewJPEGQuality}); err != nil {
		log.Warnf("Failed encoding preview JPEG: %v", err)
	}
}
