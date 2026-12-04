package engine

import (
	"bytes"
	"context"
	"encoding/json"
	stdjpeg "image/jpeg"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"timelapse-queue/filebrowse"
	"timelapse-queue/process"
	"timelapse-queue/util"
)

func makeSyntheticVideo(t *testing.T, ffmpegBin, outPath string, width, height, fps, durSec int) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(outPath), 0755); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(ffmpegBin,
		"-hide_banner", "-loglevel", "error", "-y",
		"-f", "lavfi",
		"-i", "testsrc2=size="+strconv.Itoa(width)+"x"+strconv.Itoa(height)+":rate="+strconv.Itoa(fps)+":duration="+strconv.Itoa(durSec),
		"-c:v", "libx264",
		"-preset", "ultrafast",
		"-pix_fmt", "yuv420p",
		"-g", strconv.Itoa(fps),
		outPath,
	)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("create synthetic video %s: %v\n%s", outPath, err, string(out))
	}
}

func TestVideoValidateConvertSafetyAndPersistence(t *testing.T) {
	ffmpegBin, err := util.LocateFFmpeg()
	if err != nil {
		t.Skip("ffmpeg not installed")
	}

	root := t.TempDir()
	srcVideo := filepath.Join(root, "clip.mp4")
	makeSyntheticVideo(t, ffmpegBin, srcVideo, 320, 240, 10, 8)

	fb := filebrowse.NewFileBrowser(root)
	tl, err := fb.GetTimelapse("clip.mp4")
	if err != nil {
		t.Fatalf("GetTimelapse(clip.mp4): %v", err)
	}

	ctx := context.Background()

	// 1. Validation rejections
	badCases := []struct {
		name string
		cfg  *baseConfig
		want string
	}{
		{
			name: "rename_only_disallowed_for_video",
			cfg: &baseConfig{
				Path: "clip.mp4", OutputName: "out_ren", X: 0, Y: 0, Width: 320, Height: 240,
				StartFrame: 0, EndFrame: tl.ImageCount() - 1, OutputProfileName: ProfileOriginalName,
				RenameOnly: true,
			},
			want: "rename-only",
		},
		{
			name: "cannot_overwrite_source_video",
			cfg: &baseConfig{
				Path: "clip.mp4", OutputName: "clip", X: 0, Y: 0, Width: 320, Height: 240,
				StartFrame: 0, EndFrame: tl.ImageCount() - 1, OutputProfileName: ProfileOriginalName,
			},
			want: "source video",
		},
		{
			name: "cannot_combine_interval_and_skip",
			cfg: &baseConfig{
				Path: "clip.mp4", OutputName: "out_both", X: 0, Y: 0, Width: 320, Height: 240,
				StartFrame: 0, EndFrame: tl.ImageCount() - 1, OutputProfileName: ProfileOriginalName,
				ExtractIntervalSec: 1.0, Skip: 2,
			},
			want: "cannot combine",
		},
		{
			name: "fixed_1080p_rejects_320x240_crop",
			cfg: &baseConfig{
				Path: "clip.mp4", OutputName: "out_1080", X: 0, Y: 0, Width: 320, Height: 240,
				StartFrame: 0, EndFrame: tl.ImageCount() - 1, OutputProfileName: "1080p (1920x1080)",
			},
			want: "at least 1920 x 1080",
		},
	}
	for _, tc := range badCases {
		t.Run(tc.name, func(t *testing.T) {
			err := tc.cfg.Validate(ctx, tl)
			if err == nil || !strings.Contains(strings.ToLower(err.Error()), strings.ToLower(tc.want)) {
				t.Fatalf("Validate err = %v, want substring %q", err, tc.want)
			}
		})
	}

	// 2. Full end-to-end conversion (Original profile + 1.0s interval + Comet stacking)
	cfg := &baseConfig{
		Path:               "clip.mp4",
		OutputName:         "clip_1s_comet",
		X:                  0,
		Y:                  0,
		Width:              320,
		Height:             240,
		StartFrame:         0,
		EndFrame:           tl.ImageCount() - 1,
		ExtractIntervalSec: 1.0,
		FrameRate:          30,
		OutputProfileName:  ProfileOriginalName,
		Stack:              true,
		StackMode:          process.EffectCometLighten,
		StackWindow:        4,
	}
	if err := cfg.Validate(ctx, tl); err != nil {
		t.Fatalf("Validate valid video config: %v", err)
	}

	store, err := OpenJobStore(filepath.Join(t.TempDir(), "queue.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })

	q, err := NewJobQueueWithStore(store, fb)
	if err != nil {
		t.Fatal(err)
	}
	startTestLoop(t, q)

	q.AddJob(cfg, tl)

	// Wait for job completion
	deadline := time.Now().Add(30 * time.Second)
	var jobID int
	for time.Now().Before(deadline) {
		rec := httptest.NewRecorder()
		q.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/queue", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("/queue status = %d", rec.Code)
		}
		var snap struct {
			Queue []struct {
				ID             int
				State          string
				ExpectedFrames int
			}
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &snap); err != nil {
			t.Fatal(err)
		}
		if len(snap.Queue) == 1 {
			jobID = snap.Queue[0].ID
			if snap.Queue[0].State == string(StateDone) {
				if snap.Queue[0].ExpectedFrames < 8 || snap.Queue[0].ExpectedFrames > 10 {
					t.Fatalf("ExpectedFrames = %d, want ~9", snap.Queue[0].ExpectedFrames)
				}
				break
			}
			if snap.Queue[0].State == string(StateFailed) {
				logBytes, _ := os.ReadFile(filepath.Join(root, "clip_1s_comet.mp4.log"))
				t.Fatalf("video conversion job failed:\n%s", string(logBytes))
			}
		}
		time.Sleep(100 * time.Millisecond)
	}

	outMP4 := filepath.Join(root, "clip_1s_comet.mp4")
	info, err := os.Stat(outMP4)
	if err != nil || info.Size() == 0 {
		t.Fatalf("expected non-empty output video %s, stat=(%v, %v)", outMP4, info, err)
	}

	// 3. Verify SQLite persistence retains ExtractIntervalSec across restart
	records, err := store.LoadAll()
	if err != nil || len(records) != 1 {
		t.Fatalf("LoadAll = (%d, %v), want 1", len(records), err)
	}
	var savedCfg baseConfig
	if err := json.Unmarshal([]byte(records[0].ConfigJSON), &savedCfg); err != nil {
		t.Fatal(err)
	}
	if savedCfg.ExtractIntervalSec != 1.0 {
		t.Fatalf("persisted ExtractIntervalSec = %v, want 1.0", savedCfg.ExtractIntervalSec)
	}

	// 4. Verify Delete removes ONLY output .mp4 + .mp4.log and preserves source clip.mp4
	delForm := url.Values{}
	delForm.Set("id", strconv.Itoa(jobID))
	delReq := httptest.NewRequest(http.MethodPost, "/queue-delete", strings.NewReader(delForm.Encode()))
	delReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	delRec := httptest.NewRecorder()
	q.ServeDelete(delRec, delReq)
	if delRec.Code != http.StatusOK {
		t.Fatalf("ServeDelete(%d) status = %d: %s", jobID, delRec.Code, delRec.Body.String())
	}
	if _, err := os.Stat(outMP4); !os.IsNotExist(err) {
		t.Fatalf("expected output %s to be deleted", outMP4)
	}
	if _, err := os.Stat(srcVideo); err != nil {
		t.Fatalf("source video %s must NOT be deleted: %v", srcVideo, err)
	}
}

func TestVideoEffectPreviewHandler(t *testing.T) {
	ffmpegBin, err := util.LocateFFmpeg()
	if err != nil {
		t.Skip("ffmpeg not installed")
	}

	root := t.TempDir()
	makeSyntheticVideo(t, ffmpegBin, filepath.Join(root, "clip.mp4"), 320, 240, 10, 6)

	fb := filebrowse.NewFileBrowser(root)
	h := &PreviewHandler{Browser: fb}

	reqBody := previewRequest{
		Path:               "clip.mp4",
		X:                  0,
		Y:                  0,
		Width:              320,
		Height:             240,
		StartFrame:         0,
		EndFrame:           59,
		ExtractIntervalSec: 0.5,
		PreviewFrame:       45,
		Stack:              true,
		StackMode:          process.EffectChromaticEcho,
		StackWindow:        3,
	}
	raw, _ := json.Marshal(reqBody)

	call := func() *httptest.ResponseRecorder {
		form := url.Values{}
		form.Set("request", string(raw))
		r := httptest.NewRequest(http.MethodPost, "/preview-effect", strings.NewReader(form.Encode()))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		return rec
	}

	rec1 := call()
	if rec1.Code != http.StatusOK {
		t.Fatalf("preview #1 status = %d: %s", rec1.Code, rec1.Body.String())
	}
	if _, err := stdjpeg.Decode(bytes.NewReader(rec1.Body.Bytes())); err != nil {
		t.Fatalf("preview #1 invalid jpeg: %v", err)
	}
	used, _ := strconv.Atoi(rec1.Header().Get("X-Preview-Frames-Used"))
	if used < 3 {
		t.Fatalf("X-Preview-Frames-Used = %d, want >= 3", used)
	}

	// Second identical request should hit the LRU cache.
	rec2 := call()
	if rec2.Code != http.StatusOK {
		t.Fatalf("preview #2 status = %d: %s", rec2.Code, rec2.Body.String())
	}
	hits, _ := strconv.Atoi(rec2.Header().Get("X-Preview-Cache-Hits"))
	if hits < used {
		t.Fatalf("X-Preview-Cache-Hits = %d, want >= %d", hits, used)
	}
}

// TestVideoEndToEndHTTPWithBigBuckBunny exercises the full HTTP server stack
// (/filebrowser, /timelapse, /image, /preview-effect, /convert, /queue, /queue-delete)
// against the real CC-BY Big Buck Bunny testdata sample video.
func TestVideoEndToEndHTTPWithBigBuckBunny(t *testing.T) {
	if _, err := util.LocateFFmpeg(); err != nil {
		t.Skip("ffmpeg not installed")
	}

	srcSample := filepath.Join("..", "testing", "testdata", "big_buck_bunny.mp4")
	sampleBytes, err := os.ReadFile(srcSample)
	if err != nil {
		t.Fatalf("read testdata sample %s: %v", srcSample, err)
	}

	root := t.TempDir()
	videoPath := filepath.Join(root, "big_buck_bunny.mp4")
	if err := os.WriteFile(videoPath, sampleBytes, 0644); err != nil {
		t.Fatal(err)
	}

	fb := filebrowse.NewFileBrowser(root)
	store, err := OpenJobStore(filepath.Join(t.TempDir(), "queue.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })

	q, err := NewJobQueueWithStore(store, fb)
	if err != nil {
		t.Fatal(err)
	}
	startTestLoop(t, q)

	mux := http.NewServeMux()
	mux.Handle("/filebrowser", fb)
	mux.HandleFunc("/timelapse", fb.ServeTimelapse)
	mux.Handle("/image", &filebrowse.ImageHost{Browser: fb})
	mux.Handle("/preview-effect", &PreviewHandler{Browser: fb})
	mux.Handle("/convert", &TestServer{Browser: fb, Queue: q})
	mux.Handle("/queue", q)
	mux.HandleFunc("/queue-delete", q.ServeDelete)

	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)

	// 1. /filebrowser discovers big_buck_bunny.mp4 with probed metadata
	resp, err := http.Get(srv.URL + "/filebrowser?path=")
	if err != nil {
		t.Fatal(err)
	}
	var fbResp filebrowse.Response
	if err := json.NewDecoder(resp.Body).Decode(&fbResp); err != nil {
		resp.Body.Close()
		t.Fatal(err)
	}
	resp.Body.Close()
	if len(fbResp.Videos) != 1 || fbResp.Videos[0].Name != "big_buck_bunny.mp4" {
		t.Fatalf("unexpected /filebrowser videos: %+v", fbResp.Videos)
	}
	if fbResp.Videos[0].Width != 640 || fbResp.Videos[0].Height != 360 || fbResp.Videos[0].Count != 300 {
		t.Fatalf("unexpected probed video meta: %+v", fbResp.Videos[0])
	}

	// 2. /timelapse returns full Video metadata
	resp, err = http.Get(srv.URL + "/timelapse?path=big_buck_bunny.mp4")
	if err != nil {
		t.Fatal(err)
	}
	var view filebrowse.TimelapseView
	if err := json.NewDecoder(resp.Body).Decode(&view); err != nil {
		resp.Body.Close()
		t.Fatal(err)
	}
	resp.Body.Close()
	if view.Kind != filebrowse.KindVideo || view.Count != 300 || view.Width != 640 || view.Height != 360 {
		t.Fatalf("unexpected /timelapse view: %+v", view)
	}

	// 3. /image serves both thumbnail and mid-clip full-resolution JPEG frame
	for _, tc := range []struct {
		query  string
		maxDim int
	}{
		{"/image?path=big_buck_bunny.mp4&thumb=true", filebrowse.ThumbSize},
		{"/image?path=big_buck_bunny.mp4&index=150", 640},
	} {
		r, err := http.Get(srv.URL + tc.query)
		if err != nil {
			t.Fatal(err)
		}
		imgCfg, err := stdjpeg.DecodeConfig(r.Body)
		r.Body.Close()
		if err != nil || imgCfg.Width <= 0 || imgCfg.Width > tc.maxDim {
			t.Fatalf("%s decode failed: cfg=%+v err=%v", tc.query, imgCfg, err)
		}
	}

	// 4. /preview-effect works on Big Buck Bunny with time-interval extraction
	prevPayload, _ := json.Marshal(previewRequest{
		Path:               "big_buck_bunny.mp4",
		X:                  80,
		Y:                  45,
		Width:              480,
		Height:             270,
		StartFrame:         0,
		EndFrame:           299,
		ExtractIntervalSec: 0.5,
		PreviewFrame:       180,
		Stack:              true,
		StackMode:          process.EffectMotionBlurEMA,
		StackWindow:        6,
	})
	pr, err := http.PostForm(srv.URL+"/preview-effect", url.Values{"request": {string(prevPayload)}})
	if err != nil {
		t.Fatal(err)
	}
	if pr.StatusCode != http.StatusOK {
		pr.Body.Close()
		t.Fatalf("/preview-effect status = %d", pr.StatusCode)
	}
	if _, err := stdjpeg.Decode(pr.Body); err != nil {
		pr.Body.Close()
		t.Fatalf("/preview-effect invalid jpeg: %v", err)
	}
	pr.Body.Close()

	// 5. Submit both a dense (0.5s) and sparse (3.0s) conversion job via POST /convert
	submitAndWait := func(outName string, intervalSec float64) int {
		t.Helper()
		convPayload, _ := json.Marshal(&baseConfig{
			Path:               "big_buck_bunny.mp4",
			OutputName:         outName,
			X:                  80,
			Y:                  45,
			Width:              480,
			Height:             270,
			StartFrame:         0,
			EndFrame:           299,
			ExtractIntervalSec: intervalSec,
			FrameRate:          30,
			OutputProfileName:  ProfileOriginalName,
		})
		cr, err := http.PostForm(srv.URL+"/convert", url.Values{"request": {string(convPayload)}})
		if err != nil {
			t.Fatal(err)
		}
		var body bytes.Buffer
		_, _ = body.ReadFrom(cr.Body)
		cr.Body.Close()
		if cr.StatusCode != http.StatusOK {
			t.Fatalf("POST /convert (%s) status=%d body=%s", outName, cr.StatusCode, body.String())
		}

		deadline := time.Now().Add(30 * time.Second)
		for time.Now().Before(deadline) {
			qr, err := http.Get(srv.URL + "/queue")
			if err != nil {
				t.Fatal(err)
			}
			var snap struct {
				Queue []struct {
					ID     int
					State  string
					Config struct {
						OutputName string
					}
				}
			}
			_ = json.NewDecoder(qr.Body).Decode(&snap)
			qr.Body.Close()
			for _, j := range snap.Queue {
				if j.Config.OutputName == outName {
					if j.State == string(StateDone) {
						outFile := filepath.Join(root, outName+".mp4")
						info, err := os.Stat(outFile)
						if err != nil || info.Size() == 0 {
							t.Fatalf("expected non-empty output %s: %v", outFile, err)
						}
						return j.ID
					}
					if j.State == string(StateFailed) {
						logBytes, _ := os.ReadFile(filepath.Join(root, outName+".mp4.log"))
						t.Fatalf("job %s failed:\n%s", outName, string(logBytes))
					}
				}
			}
			time.Sleep(100 * time.Millisecond)
		}
		t.Fatalf("timed out waiting for job %s", outName)
		return 0
	}

	denseID := submitAndWait("bbb_dense_0_5s", 0.5)
	sparseID := submitAndWait("bbb_sparse_3s", 3.0)

	// 6. Delete both rendered outputs via /queue-delete and verify source video remains intact
	for _, id := range []int{denseID, sparseID} {
		dr, err := http.PostForm(srv.URL+"/queue-delete", url.Values{"id": {strconv.Itoa(id)}})
		if err != nil {
			t.Fatal(err)
		}
		dr.Body.Close()
		if dr.StatusCode != http.StatusOK {
			t.Fatalf("POST /queue-delete (%d) status = %d", id, dr.StatusCode)
		}
	}
	if _, err := os.Stat(videoPath); err != nil {
		t.Fatalf("source video big_buck_bunny.mp4 must remain untouched after delete: %v", err)
	}
}
