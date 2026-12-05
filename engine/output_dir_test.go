package engine

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	stdjpeg "image/jpeg"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"timelapse-queue/filebrowse"
	"timelapse-queue/util"
)

func TestOutputDirValidationAndEndToEnd(t *testing.T) {
	ffmpegBin, err := util.LocateFFmpeg()
	if err != nil {
		t.Skip("ffmpeg not installed")
	}

	root := t.TempDir()
	srcDir := filepath.Join(root, "src")
	exportDir := filepath.Join(root, "exports", "2026")
	if err := os.MkdirAll(srcDir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(exportDir, 0755); err != nil {
		t.Fatal(err)
	}

	srcVideo := filepath.Join(srcDir, "clip.mp4")
	makeSyntheticVideo(t, ffmpegBin, srcVideo, 320, 240, 10, 4)

	// Pre-populate an existing file in exportDir for collision testing.
	if err := os.WriteFile(filepath.Join(exportDir, "taken.mp4"), []byte("existing"), 0644); err != nil {
		t.Fatal(err)
	}

	fb := filebrowse.NewFileBrowser(root)
	fb.OpenPathPrefix = `Z:\`
	fb.BrowseProbeBudget = 30 * time.Second
	fb.ChildProbeBudget = 30 * time.Second

	tl, err := fb.GetTimelapse("src/clip.mp4")
	if err != nil {
		t.Fatalf("GetTimelapse(src/clip.mp4): %v", err)
	}

	ctx := context.Background()

	// 1. Validation rejections
	badCases := []struct {
		name string
		cfg  *baseConfig
		want string
	}{
		{
			name: "missing_output_dir",
			cfg: &baseConfig{
				Path: "src/clip.mp4", OutputName: "out", OutputDir: "does-not-exist",
				X: 0, Y: 0, Width: 320, Height: 240, StartFrame: 0, EndFrame: tl.ImageCount() - 1,
				OutputProfileName: ProfileOriginalName,
			},
			want: "not found",
		},
		{
			name: "traversal_output_dir",
			cfg: &baseConfig{
				Path: "src/clip.mp4", OutputName: "out", OutputDir: "../outside",
				X: 0, Y: 0, Width: 320, Height: 240, StartFrame: 0, EndFrame: tl.ImageCount() - 1,
				OutputProfileName: ProfileOriginalName,
			},
			want: "invalid folder path",
		},
		{
			name: "output_name_with_separator",
			cfg: &baseConfig{
				Path: "src/clip.mp4", OutputName: "sub/out", OutputDir: "exports/2026",
				X: 0, Y: 0, Width: 320, Height: 240, StartFrame: 0, EndFrame: tl.ImageCount() - 1,
				OutputProfileName: ProfileOriginalName,
			},
			want: "invalid output filename",
		},
		{
			name: "collision_in_custom_output_dir",
			cfg: &baseConfig{
				Path: "src/clip.mp4", OutputName: "taken", OutputDir: "exports/2026",
				X: 0, Y: 0, Width: 320, Height: 240, StartFrame: 0, EndFrame: tl.ImageCount() - 1,
				OutputProfileName: ProfileOriginalName,
			},
			want: "already exists",
		},
		{
			name: "source_video_overwrite_when_output_dir_matches_source",
			cfg: &baseConfig{
				Path: "src/clip.mp4", OutputName: "clip", OutputDir: "src",
				X: 0, Y: 0, Width: 320, Height: 240, StartFrame: 0, EndFrame: tl.ImageCount() - 1,
				OutputProfileName: ProfileOriginalName,
			},
			want: "source video",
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

	// Also verify RenameOnly + custom OutputDir is rejected on an image sequence.
	seqDir := filepath.Join(root, "seq")
	if err := os.MkdirAll(seqDir, 0755); err != nil {
		t.Fatal(err)
	}
	var jpgBuf bytes.Buffer
	if err := stdjpeg.Encode(&jpgBuf, image.NewRGBA(image.Rect(0, 0, 320, 240)), nil); err != nil {
		t.Fatal(err)
	}
	for i := 1; i <= 3; i++ {
		if err := os.WriteFile(filepath.Join(seqDir, "G00000"+strconv.Itoa(i)+".JPG"), jpgBuf.Bytes(), 0644); err != nil {
			t.Fatal(err)
		}
	}
	seqTL, err := fb.GetTimelapse("seq/G000001.JPG")
	if err != nil {
		t.Fatalf("GetTimelapse(seq): %v", err)
	}
	renameCfg := &baseConfig{
		Path:              "seq/G000001.JPG",
		OutputName:        "ren",
		OutputDir:         "exports/2026",
		X:                 0,
		Y:                 0,
		Width:             320,
		Height:            240,
		StartFrame:        0,
		EndFrame:          seqTL.ImageCount() - 1,
		FrameRate:         60,
		OutputProfileName: ProfileOriginalName,
		RenameOnly:        true,
	}
	if err := renameCfg.Validate(ctx, seqTL); err == nil || !strings.Contains(strings.ToLower(err.Error()), "rename-only") {
		t.Fatalf("RenameOnly + custom OutputDir err = %v, want rename-only error", err)
	}

	// 2. Same filename as source video IS allowed when saving to a different OutputDir!
	cfg := &baseConfig{
		Path:              "src/clip.mp4",
		OutputName:        "clip",
		OutputDir:         "exports/2026",
		X:                 0,
		Y:                 0,
		Width:             320,
		Height:            240,
		StartFrame:        0,
		EndFrame:          tl.ImageCount() - 1,
		FrameRate:         30,
		OutputProfileName: ProfileOriginalName,
	}
	if err := cfg.Validate(ctx, tl); err != nil {
		t.Fatalf("Validate valid custom OutputDir config: %v", err)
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
	q.OpenPathPrefix = `Z:\`
	startTestLoop(t, q)

	q.AddJob(cfg, tl)

	completed := waitForJob(t, q, 60*time.Second, "custom output dir conversion", func(j queueJobSnapshot) bool {
		if j.State == StateFailed {
			logBytes, _ := os.ReadFile(filepath.Join(exportDir, "clip.mp4.log"))
			t.Fatalf("conversion failed:\n%s", string(logBytes))
		}
		return j.State == StateDone
	})

	// 3. Output .mp4 and .mp4.log live in exports/2026, NOT src/.
	outMP4 := filepath.Join(exportDir, "clip.mp4")
	outLog := filepath.Join(exportDir, "clip.mp4.log")
	if info, err := os.Stat(outMP4); err != nil || info.Size() == 0 {
		t.Fatalf("expected non-empty %s, stat=(%v, %v)", outMP4, info, err)
	}
	if info, err := os.Stat(outLog); err != nil || info.Size() == 0 {
		t.Fatalf("expected non-empty %s, stat=(%v, %v)", outLog, info, err)
	}
	if _, err := os.Stat(filepath.Join(srcDir, "clip.mp4.log")); !os.IsNotExist(err) {
		t.Fatalf("log file should not be written in source folder")
	}

	// 4. Queue OutputSystemPath resolves to Z:\exports\2026\clip.mp4.
	wantSysPath := `Z:\exports\2026\clip.mp4`
	if completed.OutputSystemPath != wantSysPath {
		t.Fatalf("OutputSystemPath = %q, want %q", completed.OutputSystemPath, wantSysPath)
	}

	// 5. LogHost serves log via ?dir=exports/2026&name=clip.mp4.log.
	lh := &filebrowse.LogHost{Browser: fb}
	logRec := httptest.NewRecorder()
	lh.ServeHTTP(logRec, httptest.NewRequest(http.MethodGet, "/log?dir=exports/2026&name=clip.mp4.log", nil))
	if logRec.Code != http.StatusOK || logRec.Body.Len() == 0 {
		t.Fatalf("LogHost custom dir status=%d len=%d", logRec.Code, logRec.Body.Len())
	}

	// 6. SQLite persistence retains OutputDir.
	records, err := store.LoadAll()
	if err != nil || len(records) != 1 {
		t.Fatalf("LoadAll = (%d, %v), want 1", len(records), err)
	}
	var savedCfg baseConfig
	if err := json.Unmarshal([]byte(records[0].ConfigJSON), &savedCfg); err != nil {
		t.Fatal(err)
	}
	if savedCfg.OutputDir != "exports/2026" {
		t.Fatalf("persisted OutputDir = %q, want %q", savedCfg.OutputDir, "exports/2026")
	}

	// 7. Delete removes ONLY exports/2026/clip.mp4 + .log and keeps src/clip.mp4 intact.
	delRec := postOp(q.ServeDelete, "/queue-delete", completed.ID)
	if delRec.Code != http.StatusOK {
		t.Fatalf("ServeDelete status = %d: %s", delRec.Code, delRec.Body.String())
	}
	if _, err := os.Stat(outMP4); !os.IsNotExist(err) {
		t.Fatalf("expected %s to be deleted", outMP4)
	}
	if _, err := os.Stat(outLog); !os.IsNotExist(err) {
		t.Fatalf("expected %s to be deleted", outLog)
	}
	if _, err := os.Stat(srcVideo); err != nil {
		t.Fatalf("source video %s must remain intact: %v", srcVideo, err)
	}
}

func TestOutputDirRootAndRetryCleanup(t *testing.T) {
	fb, tlPath := setupTestMedia(t)
	fb.OpenPathPrefix = `/mnt/timelapses`
	tl, err := fb.GetTimelapse(tlPath)
	if err != nil {
		t.Fatal(err)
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
	q.OpenPathPrefix = `/mnt/timelapses`

	attempt := 0
	q.convertFn = func(ctx context.Context, cfg Config, tl filebrowse.ITimelapse, progress chan<- int) error {
		defer close(progress)
		attempt++
		outPath, err := tl.GetOutputFullPathInDir(cfg.GetOutputDir(), cfg.GetFilename())
		if err != nil {
			return err
		}
		if attempt == 1 {
			// Simulate partial output before failure.
			if err := os.WriteFile(outPath, []byte("partial"), 0644); err != nil {
				return err
			}
			return errors.New("simulated failure")
		}
		// On retry, retryJob must have removed the stale partial output in media root.
		if _, err := os.Stat(outPath); !os.IsNotExist(err) {
			return errors.New("partial output in custom root dir was not cleaned before retry")
		}
		if err := os.WriteFile(outPath, []byte("complete-mp4"), 0644); err != nil {
			return err
		}
		progress <- 100
		return nil
	}

	startTestLoop(t, q)

	// OutputDir: "." saves at media root even though source images live in seq/.
	cfg := testConfig(tlPath, "root_out")
	cfg.OutputDir = "."
	q.AddJob(cfg, tl)

	waitForState(t, q, 1, StateFailed)

	// Retry via HTTP handler and verify partial output was cleaned and retry succeeds.
	form := url.Values{"id": {"1"}}
	req := httptest.NewRequest(http.MethodPost, "/queue-retry", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	rec := httptest.NewRecorder()
	q.ServeRetry(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("ServeRetry status = %d: %s", rec.Code, rec.Body.String())
	}

	done := waitForState(t, q, 1, StateDone)
	if done.OutputSystemPath != "/mnt/timelapses/root_out.mp4" {
		t.Fatalf("root OutputSystemPath = %q, want /mnt/timelapses/root_out.mp4", done.OutputSystemPath)
	}

	rootOut, err := fb.ResolveDirOutputPath(".", "root_out.mp4")
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(rootOut)
	if err != nil || string(data) != "complete-mp4" {
		t.Fatalf("root output = (%q, %v), want complete-mp4", string(data), err)
	}
}
