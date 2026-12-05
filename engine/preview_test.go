package engine

import (
	"bytes"
	"context"
	"encoding/json"
	stdjpeg "image/jpeg"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"timelapse-queue/filebrowse"
	"timelapse-queue/process"
)

func TestPreviewEffectHandlerAndCache(t *testing.T) {
	// Reuse real GoPro testdata sequence from testing/testdata.
	root, err := filepath.Abs("../testing")
	if err != nil {
		t.Fatalf("abs path: %v", err)
	}
	fb := filebrowse.NewFileBrowser(root)
	handler := &PreviewHandler{Browser: fb}

	postPreview := func(payload map[string]interface{}) *httptest.ResponseRecorder {
		raw, err := json.Marshal(payload)
		if err != nil {
			t.Fatalf("marshal: %v", err)
		}
		form := url.Values{}
		form.Set("request", string(raw))
		req := httptest.NewRequest(http.MethodPost, "/preview-effect", strings.NewReader(form.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	// 1. Cold render of Comet Trails on real 4000x3000 sequence cropped to 16:9.
	rec1 := postPreview(map[string]interface{}{
		"Path":         "testdata/G0021015.JPG",
		"X":            0,
		"Y":            375,
		"Width":        4000,
		"Height":       2250,
		"StartFrame":   0,
		"EndFrame":     4,
		"Skip":         1,
		"PreviewFrame": 4,
		"Stack":        true,
		"StackMode":    process.EffectCometLighten,
		"StackWindow":  5,
		"EffectParams": map[string]float64{"falloff": 0},
	})
	if rec1.Code != http.StatusOK {
		t.Fatalf("cold preview status = %d, body = %s", rec1.Code, rec1.Body.String())
	}
	img1, err := stdjpeg.Decode(bytes.NewReader(rec1.Body.Bytes()))
	if err != nil {
		t.Fatalf("decode JPEG: %v", err)
	}
	// Verify aspect ratio (~16:9) and downscaled preview width (<= 640px).
	if img1.Bounds().Dx() > previewMaxWidth || img1.Bounds().Dx() < 200 {
		t.Fatalf("unexpected preview width: %v", img1.Bounds())
	}
	ratio := float64(img1.Bounds().Dx()) / float64(img1.Bounds().Dy())
	if ratio < 1.65 || ratio > 1.90 {
		t.Fatalf("preview aspect ratio = %.2f, want ~1.78 (16:9)", ratio)
	}

	// 2. Warm render switching to Motion Blur EMA — must hit LRU cache for all 5 frames!
	rec2 := postPreview(map[string]interface{}{
		"Path":         "testdata/G0021015.JPG",
		"X":            0,
		"Y":            375,
		"Width":        4000,
		"Height":       2250,
		"StartFrame":   0,
		"EndFrame":     4,
		"Skip":         1,
		"PreviewFrame": 4,
		"Stack":        true,
		"StackMode":    process.EffectMotionBlurEMA,
		"StackWindow":  4,
	})
	if rec2.Code != http.StatusOK {
		t.Fatalf("warm preview status = %d, body = %s", rec2.Code, rec2.Body.String())
	}
	hits, _ := strconv.Atoi(rec2.Header().Get("X-Preview-Cache-Hits"))
	used, _ := strconv.Atoi(rec2.Header().Get("X-Preview-Frames-Used"))
	if used != 5 || hits != 5 {
		t.Fatalf("expected 5/5 cache hits on warm switch, got hits=%d used=%d", hits, used)
	}

	// 3. CompareOriginal returns single frame cleanly from cache.
	rec3 := postPreview(map[string]interface{}{
		"Path":            "testdata/G0021015.JPG",
		"X":               0,
		"Y":               375,
		"Width":           4000,
		"Height":          2250,
		"StartFrame":      0,
		"EndFrame":        4,
		"Skip":            1,
		"PreviewFrame":    4,
		"Stack":           true,
		"StackMode":       process.EffectCrowdEraser,
		"CompareOriginal": true,
	})
	if rec3.Code != http.StatusOK {
		t.Fatalf("original preview status = %d, body = %s", rec3.Code, rec3.Body.String())
	}
	if _, err := stdjpeg.Decode(bytes.NewReader(rec3.Body.Bytes())); err != nil {
		t.Fatalf("decode original JPEG: %v", err)
	}

	// 4. Exercise all Phase 2 creative effects from warm cache.
	creativeCases := []struct {
		mode   string
		window int
		params map[string]float64
	}{
		{process.EffectAdditiveGlow, 4, map[string]float64{"intensity": 2}},
		{process.EffectChromaticEcho, 2, nil},
		{process.EffectSlitScan, 5, map[string]float64{"direction": 0, "slices": 0}},
		{process.EffectSlitScan, 5, map[string]float64{"direction": 4, "slices": 12}},
		{process.EffectChronoEcho, 2, map[string]float64{"echo_count": 3, "sensitivity": 2}},
		{process.EffectMotionGlow, 4, map[string]float64{"palette": 1, "backdrop": 0}},
	}
	for _, tc := range creativeCases {
		rec := postPreview(map[string]interface{}{
			"Path":         "testdata/G0021015.JPG",
			"X":            0,
			"Y":            375,
			"Width":        4000,
			"Height":       2250,
			"StartFrame":   0,
			"EndFrame":     4,
			"Skip":         1,
			"PreviewFrame": 4,
			"Stack":        true,
			"StackMode":    tc.mode,
			"StackWindow":  tc.window,
			"EffectParams": tc.params,
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("creative preview %s status = %d, body = %s", tc.mode, rec.Code, rec.Body.String())
		}
		if _, err := stdjpeg.Decode(bytes.NewReader(rec.Body.Bytes())); err != nil {
			t.Fatalf("decode creative preview %s JPEG: %v", tc.mode, err)
		}
	}

	// 5. Auto-Deflicker standalone and combined with stacking.
	for _, stackOn := range []bool{false, true} {
		rec := postPreview(map[string]interface{}{
			"Path":         "testdata/G0021015.JPG",
			"X":            0,
			"Y":            375,
			"Width":        4000,
			"Height":       2250,
			"StartFrame":   0,
			"EndFrame":     4,
			"Skip":         1,
			"PreviewFrame": 4,
			"Deflicker":    true,
			"Stack":        stackOn,
			"StackMode":    process.EffectCometLighten,
			"StackWindow":  4,
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("deflicker preview (stack=%v) status = %d, body = %s", stackOn, rec.Code, rec.Body.String())
		}
		if _, err := stdjpeg.Decode(bytes.NewReader(rec.Body.Bytes())); err != nil {
			t.Fatalf("decode deflicker preview (stack=%v) JPEG: %v", stackOn, err)
		}
	}
}

func TestPreviewEffectCancellationAndNoLeak(t *testing.T) {
	root, err := filepath.Abs("../testing")
	if err != nil {
		t.Fatalf("abs path: %v", err)
	}
	fb := filebrowse.NewFileBrowser(root)
	handler := &PreviewHandler{Browser: fb}

	// Let any prior test background goroutines settle before recording baseline.
	runtime.GC()
	time.Sleep(30 * time.Millisecond)
	baseGoroutines := runtime.NumGoroutine()

	payload, _ := json.Marshal(map[string]interface{}{
		"Path":         "testdata/G0021015.JPG",
		"X":            0,
		"Y":            375,
		"Width":        4000,
		"Height":       2250,
		"StartFrame":   0,
		"EndFrame":     4,
		"Skip":         1,
		"PreviewFrame": 4,
		"Stack":        true,
		"StackMode":    process.EffectCometLighten,
		"StackWindow":  5,
	})
	form := url.Values{}
	form.Set("request", string(payload))

	// 1. Pre-cancelled context must return immediately without writing a body.
	ctx1, cancel1 := context.WithCancel(context.Background())
	cancel1()
	req1 := httptest.NewRequest(http.MethodPost, "/preview-effect", strings.NewReader(form.Encode())).WithContext(ctx1)
	req1.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	rec1 := httptest.NewRecorder()
	handler.ServeHTTP(rec1, req1)
	if rec1.Body.Len() != 0 {
		t.Fatalf("expected empty body for cancelled request, got %d bytes", rec1.Body.Len())
	}

	// 2. Mid-flight cancellation across repeated requests must never leak goroutines or semaphore slots.
	for i := 0; i < 6; i++ {
		ctx, cancel := context.WithCancel(context.Background())
		req := httptest.NewRequest(http.MethodPost, "/preview-effect", strings.NewReader(form.Encode())).WithContext(ctx)
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		rec := httptest.NewRecorder()
		done := make(chan struct{})
		go func() {
			defer close(done)
			handler.ServeHTTP(rec, req)
		}()
		time.Sleep(time.Duration(i+1) * time.Millisecond)
		cancel()
		select {
		case <-done:
		case <-time.After(30 * time.Second):
			t.Fatalf("iteration %d: ServeHTTP hung after context cancel", i)
		}
	}

	// Verify semaphore is completely released by checking slot count and serving a normal request.
	if inUse := len(handler.sem); inUse != 0 {
		t.Fatalf("preview semaphore leaked %d slot(s)", inUse)
	}
	reqOK := httptest.NewRequest(http.MethodPost, "/preview-effect", strings.NewReader(form.Encode()))
	reqOK.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	recOK := httptest.NewRecorder()
	handler.ServeHTTP(recOK, reqOK)
	if recOK.Code != http.StatusOK {
		t.Fatalf("post-cancel request failed: status=%d body=%s", recOK.Code, recOK.Body.String())
	}

	// Allow runtime scheduler to reap exited goroutines.
	deadline := time.Now().Add(15 * time.Second)
	for runtime.NumGoroutine() > baseGoroutines+4 && time.Now().Before(deadline) {
		runtime.GC()
		time.Sleep(30 * time.Millisecond)
	}
	if after := runtime.NumGoroutine(); after > baseGoroutines+4 {
		t.Fatalf("goroutine leak after cancellations: before=%d after=%d", baseGoroutines, after)
	}
}
