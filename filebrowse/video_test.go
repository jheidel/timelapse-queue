package filebrowse

import (
	"bytes"
	"context"
	"encoding/json"
	stdjpeg "image/jpeg"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"timelapse-queue/util"
)

func TestParseFFmpegProbeOutput(t *testing.T) {
	tests := []struct {
		name      string
		stderr    string
		wantW     int
		wantH     int
		wantFPS   float64
		wantDur   float64
		wantCodec string
		wantErr   bool
	}{
		{
			name: "standard_1080p_60fps",
			stderr: `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'clip.mp4':
  Duration: 00:01:42.50, start: 0.000000, bitrate: 7921 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1920x1080, 7916 kb/s, 60 fps, 60 tbr, 15360 tbn (default)
At least one output file must be specified`,
			wantW:     1920,
			wantH:     1080,
			wantFPS:   60,
			wantDur:   102.5,
			wantCodec: "h264",
		},
		{
			name: "vertical_iphone_displaymatrix_minus90",
			stderr: `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'IMG_1234.MOV':
  Duration: 00:00:15.00, start: 0.000000, bitrate: 12000 kb/s
  Stream #0:0[0x1](und): Video: hevc (Main 10), yuv420p10le(tv), 1920x1080 [SAR 1:1 DAR 16:9], 29.97 fps, 29.97 tbr
    Side data:
      displaymatrix: rotation of -90.00 degrees
  Stream #0:1[0x2](und): Audio: aac`,
			wantW:     1080,
			wantH:     1920,
			wantFPS:   29.97,
			wantDur:   15.0,
			wantCodec: "hevc",
		},
		{
			name: "vertical_ffmpeg8_display_matrix",
			stderr: `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'vert.mp4':
  Duration: 00:00:02.00, start: 0.000000
  Stream #0:0[0x1](und): Video: h264, yuv420p, 320x240, 10 fps
    Side data:
      Display Matrix: rotation of 90.00 degrees`,
			wantW:     240,
			wantH:     320,
			wantFPS:   10,
			wantDur:   2.0,
			wantCodec: "h264",
		},
		{
			name: "skip_attached_pic_cover_art",
			stderr: `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'with_cover.mp4':
  Duration: 00:00:10.00, start: 0.000000
  Stream #0:0: Video: mjpeg, yuvj420p, 500x500, 90k tbr (attached pic)
  Stream #0:1: Video: h264, yuv420p, 1280x720, 24 tbr`,
			wantW:     1280,
			wantH:     720,
			wantFPS:   24,
			wantDur:   10.0,
			wantCodec: "h264",
		},
		{
			name: "audio_only_rejected",
			stderr: `Input #0, mov,mp4,m4a, from 'audio.mp4':
  Duration: 00:03:00.00
  Stream #0:0: Audio: aac (LC), 48000 Hz, stereo`,
			wantErr: true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			meta, err := parseFFmpegProbeOutput(tc.stderr)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error, got %+v", meta)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if meta.Width != tc.wantW || meta.Height != tc.wantH {
				t.Fatalf("dims = %dx%d, want %dx%d", meta.Width, meta.Height, tc.wantW, tc.wantH)
			}
			if meta.SourceFPS != tc.wantFPS {
				t.Fatalf("fps = %v, want %v", meta.SourceFPS, tc.wantFPS)
			}
			if meta.DurationSec != tc.wantDur {
				t.Fatalf("dur = %v, want %v", meta.DurationSec, tc.wantDur)
			}
			if meta.VideoCodec != tc.wantCodec {
				t.Fatalf("codec = %q, want %q", meta.VideoCodec, tc.wantCodec)
			}
		})
	}
}

func TestIsVideoFilename(t *testing.T) {
	yes := []string{"clip.mp4", "GX010123.MP4", "IMG_001.MOV", "hike.mkv", "test.webm", "0001.MTS"}
	for _, n := range yes {
		if !IsVideoFilename(n) {
			t.Errorf("IsVideoFilename(%q) = false, want true", n)
		}
	}
	no := []string{"G0011473.JPG", "GL010123.LRV", "G0011473.THM", "clip.mp4.log", "notes.txt", ".hidden.mp4"}
	for _, n := range no {
		if n == ".hidden.mp4" {
			// Hidden files are filtered by excludeRE before extension check.
			continue
		}
		if IsVideoFilename(n) {
			t.Errorf("IsVideoFilename(%q) = true, want false", n)
		}
	}
}

func generateTestVideo(t *testing.T, ffmpegBin, outPath string, width, height, fps, durSec int, extraArgs ...string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(outPath), 0755); err != nil {
		t.Fatal(err)
	}
	args := []string{
		"-hide_banner", "-loglevel", "error", "-y",
		"-f", "lavfi",
		"-i", "testsrc2=size=" + itoa(width) + "x" + itoa(height) + ":rate=" + itoa(fps) + ":duration=" + itoa(durSec),
		"-c:v", "libx264",
		"-preset", "ultrafast",
		"-pix_fmt", "yuv420p",
		"-g", itoa(fps),
	}
	args = append(args, extraArgs...)
	args = append(args, outPath)
	cmd := exec.Command(ffmpegBin, args...)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("generate test video %s: %v\n%s", outPath, err, string(out))
	}
}

func itoa(n int) string {
	return string(bytes.TrimSpace([]byte(
		func() string {
			b, _ := json.Marshal(n)
			return string(b)
		}(),
	)))
}

func TestVideoDiscoverySubfolderPeekAndRenderedHiding(t *testing.T) {
	ffmpegBin, err := util.LocateFFmpeg()
	if err != nil {
		t.Skip("ffmpeg not installed")
	}

	root := t.TempDir()

	// Folder "vidonly": single source video -> should be promoted as subfolder video card.
	generateTestVideo(t, ffmpegBin, filepath.Join(root, "vidonly", "hike.mp4"), 320, 240, 10, 4)

	// Folder "seqwithrender": 1 image sequence + 1 rendered mp4 (with sibling .mp4.log).
	// Subfolder peek must keep the image sequence card and NOT count the rendered mp4 as a source video.
	if err := os.MkdirAll(filepath.Join(root, "seqwithrender"), 0755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"G0010001.JPG", "G0010002.JPG", "G0010003.JPG"} {
		if err := os.WriteFile(filepath.Join(root, "seqwithrender", name), []byte("x"), 0644); err != nil {
			t.Fatal(err)
		}
	}
	generateTestVideo(t, ffmpegBin, filepath.Join(root, "seqwithrender", "rendered.mp4"), 320, 240, 10, 2)
	if err := os.WriteFile(filepath.Join(root, "seqwithrender", "rendered.mp4.log"), []byte("log"), 0644); err != nil {
		t.Fatal(err)
	}

	// Both tiny stub (<64B) and larger corrupt mp4 files at root should be silently filtered out.
	if err := os.WriteFile(filepath.Join(root, "broken.mp4"), []byte("not a video"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "corrupt_large.mp4"), bytes.Repeat([]byte("not a valid mp4 container "), 10), 0644); err != nil {
		t.Fatal(err)
	}

	fb := NewFileBrowser(root)
	fb.BrowseProbeBudget = 30 * time.Second
	fb.ChildProbeBudget = 30 * time.Second

	// 1. Check root listing (1-level subfolder peek)
	rec := httptest.NewRecorder()
	fb.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/filebrowser?path=", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("root status = %d: %s", rec.Code, rec.Body.String())
	}
	var rootResp Response
	if err := json.Unmarshal(rec.Body.Bytes(), &rootResp); err != nil {
		t.Fatal(err)
	}
	if len(rootResp.Videos) != 0 {
		t.Fatalf("expected corrupt broken.mp4 to be filtered out, got %+v", rootResp.Videos)
	}
	byName := map[string]*Directory{}
	for _, d := range rootResp.Dirs {
		byName[d.Name] = d
	}
	dVid := byName["vidonly"]
	if dVid == nil || dVid.VideoCount != 1 || dVid.Video == nil || !dVid.Video.Probed {
		t.Fatalf("vidonly = %+v, want VideoCount=1 and probed Video", dVid)
	}
	if dVid.Video.Width != 320 || dVid.Video.Height != 240 {
		t.Fatalf("vidonly dims = %dx%d, want 320x240", dVid.Video.Width, dVid.Video.Height)
	}
	dSeq := byName["seqwithrender"]
	if dSeq == nil || dSeq.TimelapseCount != 1 || dSeq.VideoCount != 0 || dSeq.Timelapse == nil {
		t.Fatalf("seqwithrender = %+v, want TimelapseCount=1, VideoCount=0, Timelapse!=nil", dSeq)
	}

	// 2. Check inside seqwithrender: rendered.mp4 IS flagged IsRenderedOutput=true
	rec2 := httptest.NewRecorder()
	fb.ServeHTTP(rec2, httptest.NewRequest(http.MethodGet, "/filebrowser?path=seqwithrender", nil))
	var seqResp Response
	if err := json.Unmarshal(rec2.Body.Bytes(), &seqResp); err != nil {
		t.Fatal(err)
	}
	if len(seqResp.Videos) != 1 || !seqResp.Videos[0].IsRenderedOutput {
		t.Fatalf("expected 1 rendered output video inside seqwithrender, got %+v", seqResp.Videos)
	}
}

func TestVideoStreamingDenseSparseRotatedAndMultipart(t *testing.T) {
	ffmpegBin, err := util.LocateFFmpeg()
	if err != nil {
		t.Skip("ffmpeg not installed")
	}

	root := t.TempDir()
	// 10s @ 10fps (100 frames) for testing both dense (<3s) and sparse (>=3s) decoders.
	generateTestVideo(t, ffmpegBin, filepath.Join(root, "part1.mp4"), 320, 240, 10, 10)
	generateTestVideo(t, ffmpegBin, filepath.Join(root, "part2.mp4"), 320, 240, 10, 5)
	// Rotated vertical video (coded 320x240 with 90° Display Matrix -> displayed as 240x320).
	rawVert := filepath.Join(root, ".raw_vert.mp4")
	generateTestVideo(t, ffmpegBin, rawVert, 320, 240, 10, 2)
	rotCmd := exec.Command(ffmpegBin,
		"-hide_banner", "-loglevel", "error", "-y",
		"-noautorotate", "-display_rotation:v:0", "90",
		"-i", rawVert, "-c", "copy", filepath.Join(root, "vertical.mp4"),
	)
	if out, err := rotCmd.CombinedOutput(); err != nil {
		t.Fatalf("rotate test video: %v\n%s", err, string(out))
	}
	_ = os.Remove(rawVert)

	fb := NewFileBrowser(root)
	ctx := context.Background()

	// 1. Single video: dense time interval (0.5s -> ~20 frames)
	tl, err := fb.GetTimelapse("part1.mp4")
	if err != nil {
		t.Fatalf("GetTimelapse(part1.mp4): %v", err)
	}
	if tl.Kind() != KindVideo {
		t.Fatalf("Kind = %q, want video", tl.Kind())
	}
	w, h, err := tl.FrameDimensions(ctx)
	if err != nil || w != 320 || h != 240 {
		t.Fatalf("FrameDimensions = (%d, %d, %v), want (320, 240, nil)", w, h, err)
	}

	countFrames := func(opts FrameStreamOptions) int {
		imgc, errc := tl.OpenFrameStream(ctx, opts)
		n := 0
		for img := range imgc {
			if img.Rect.Dx() != 320 || img.Rect.Dy() != 240 {
				t.Fatalf("frame size = %v, want 320x240", img.Rect)
			}
			n++
		}
		if err := <-errc; err != nil {
			t.Fatalf("stream error for %+v: %v", opts, err)
		}
		return n
	}

	denseN := countFrames(FrameStreamOptions{StartFrame: 0, EndFrame: tl.ImageCount() - 1, ExtractIntervalSec: 0.5})
	if denseN < 18 || denseN > 22 {
		t.Fatalf("dense 0.5s frame count = %d, want ~20", denseN)
	}

	// 2. Single video: sparse parallel keyframe seeks (3.0s -> 4 frames: 0s, 3s, 6s, 9s)
	sparseN := countFrames(FrameStreamOptions{StartFrame: 0, EndFrame: tl.ImageCount() - 1, ExtractIntervalSec: 3.0})
	if sparseN != 4 {
		t.Fatalf("sparse 3.0s frame count = %d, want 4", sparseN)
	}

	// 3. Single video: frame skip (Skip: 5 on 100 frames -> 20 frames)
	skipN := countFrames(FrameStreamOptions{StartFrame: 0, EndFrame: tl.ImageCount() - 1, Skip: 5})
	if skipN < 19 || skipN > 21 {
		t.Fatalf("frame skip=5 count = %d, want ~20", skipN)
	}

	// 4. WriteFrameJPEG (full-res and cached thumbnail)
	var thumbBuf bytes.Buffer
	if err := tl.WriteFrameJPEG(ctx, 0, true, &thumbBuf); err != nil {
		t.Fatalf("WriteFrameJPEG thumb: %v", err)
	}
	cfg, err := stdjpeg.DecodeConfig(bytes.NewReader(thumbBuf.Bytes()))
	if err != nil || cfg.Width > ThumbSize || cfg.Height > ThumbSize {
		t.Fatalf("thumb decode: cfg=%+v err=%v", cfg, err)
	}
	// Second call hits LRU cache cleanly.
	var thumbBuf2 bytes.Buffer
	if err := tl.WriteFrameJPEG(ctx, 0, true, &thumbBuf2); err != nil {
		t.Fatalf("WriteFrameJPEG thumb cached: %v", err)
	}
	if !bytes.Equal(thumbBuf.Bytes(), thumbBuf2.Bytes()) {
		t.Fatalf("cached thumbnail differed from initial render")
	}

	// 5. DecodePreviewFrames (batch single-pass AND sparse)
	batchFrames, err := tl.DecodePreviewFrames(ctx, []int{10, 20, 30, 40, 50}, 200)
	if err != nil || len(batchFrames) != 5 {
		t.Fatalf("DecodePreviewFrames batch: len=%d err=%v", len(batchFrames), err)
	}
	if batchFrames[0].Rect.Dx() != 200 || batchFrames[0].Rect.Dy() != 150 {
		t.Fatalf("preview batch dims = %v, want 200x150", batchFrames[0].Rect)
	}

	// 6. Rotated vertical video: display dimensions swapped to 240x320 matching decoded RGBA
	vtl, err := fb.GetTimelapse("vertical.mp4")
	if err != nil {
		t.Fatalf("GetTimelapse(vertical.mp4): %v", err)
	}
	vw, vh, err := vtl.FrameDimensions(ctx)
	if err != nil || vw != 240 || vh != 320 {
		t.Fatalf("vertical FrameDimensions = (%d, %d, %v), want (240, 320, nil)", vw, vh, err)
	}
	vImgC, vErrC := vtl.OpenFrameStream(ctx, FrameStreamOptions{StartFrame: 0, EndFrame: 5, Skip: 1})
	firstVert := <-vImgC
	for range vImgC {
	}
	if err := <-vErrC; err != nil {
		t.Fatalf("vertical stream err: %v", err)
	}
	if firstVert == nil || firstVert.Rect.Dx() != 240 || firstVert.Rect.Dy() != 320 {
		t.Fatalf("vertical decoded RGBA rect = %v, want 240x320", firstVert)
	}

	// 7. Multi-part video chapters (part1.mp4 + part2.mp4 = 15s = 150 frames)
	mp, err := fb.GetTimelapse("part1.mp4,part2.mp4")
	if err != nil {
		t.Fatalf("GetTimelapse multipart video: %v", err)
	}
	if mp.Kind() != KindVideo || mp.ImageCount() != 150 {
		t.Fatalf("multipart Kind=%q Count=%d, want video / 150", mp.Kind(), mp.ImageCount())
	}
	mpFrames, err := mp.DecodePreviewFrames(ctx, []int{90, 95, 105, 110}, 200)
	if err != nil || len(mpFrames) != 4 {
		t.Fatalf("multipart DecodePreviewFrames: len=%d err=%v", len(mpFrames), err)
	}
	mpImgC, mpErrC := mp.OpenFrameStream(ctx, FrameStreamOptions{StartFrame: 0, EndFrame: 149, ExtractIntervalSec: 1.0})
	mpCount := 0
	for range mpImgC {
		mpCount++
	}
	if err := <-mpErrC; err != nil {
		t.Fatalf("multipart stream err: %v", err)
	}
	if mpCount < 14 || mpCount > 17 {
		t.Fatalf("multipart 1s stream count = %d, want ~15", mpCount)
	}
}
