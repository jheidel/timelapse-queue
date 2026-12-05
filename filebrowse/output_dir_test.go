package filebrowse

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestFileBrowserMetadataModTimeAndSize(t *testing.T) {
	root := t.TempDir()

	// Create a subfolder with a known modification time.
	subDir := filepath.Join(root, "trip")
	if err := os.MkdirAll(subDir, 0755); err != nil {
		t.Fatal(err)
	}
	dirTime := time.Date(2026, 3, 15, 10, 30, 0, 0, time.UTC)
	if err := os.Chtimes(subDir, dirTime, dirTime); err != nil {
		t.Fatal(err)
	}

	// Create a 4-frame image sequence where the last frame has a known size and mtime.
	framePayload := strings.Repeat("J", 2048)
	lastFrameTime := time.Date(2026, 4, 1, 14, 20, 0, 0, time.UTC)
	for _, name := range []string{"G0001001.JPG", "G0001002.JPG", "G0001003.JPG", "G0001004.JPG"} {
		full := filepath.Join(root, name)
		if err := os.WriteFile(full, []byte(framePayload), 0644); err != nil {
			t.Fatal(err)
		}
		if name == "G0001004.JPG" {
			if err := os.Chtimes(full, lastFrameTime, lastFrameTime); err != nil {
				t.Fatal(err)
			}
		}
	}

	fb := NewFileBrowser(root)
	fb.BrowseProbeBudget = 30 * time.Second
	fb.ChildProbeBudget = 30 * time.Second

	rec := httptest.NewRecorder()
	fb.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/filebrowser?path=", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body.String())
	}

	var resp Response
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}

	if len(resp.Dirs) != 1 || resp.Dirs[0].Name != "trip" {
		t.Fatalf("Dirs = %+v, want [trip]", resp.Dirs)
	}
	gotDirTime, err := time.Parse(time.RFC3339, resp.Dirs[0].ModTime)
	if err != nil {
		t.Fatalf("Dir ModTime %q invalid RFC3339: %v", resp.Dirs[0].ModTime, err)
	}
	if !gotDirTime.Equal(dirTime) {
		t.Fatalf("Dir ModTime = %v, want %v", gotDirTime, dirTime)
	}

	if len(resp.Timelapses) != 1 {
		t.Fatalf("len(Timelapses) = %d, want 1", len(resp.Timelapses))
	}
	tl := resp.Timelapses[0]
	if tl.Count != 4 {
		t.Fatalf("Count = %d, want 4", tl.Count)
	}
	wantSize := int64(len(framePayload)) * 4
	if tl.EstimatedSize != wantSize {
		t.Fatalf("EstimatedSize = %d, want %d", tl.EstimatedSize, wantSize)
	}
	gotTLTime, err := time.Parse(time.RFC3339, tl.ModTime)
	if err != nil {
		t.Fatalf("Timelapse ModTime %q invalid RFC3339: %v", tl.ModTime, err)
	}
	if !gotTLTime.Equal(lastFrameTime) {
		t.Fatalf("Timelapse ModTime = %v, want %v", gotTLTime, lastFrameTime)
	}
}

func TestFileBrowserDirsOnly(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "exports"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "exports", "2026"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "G0010001.JPG"), []byte("img"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "G0010002.JPG"), []byte("img"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "exports", "existing.mp4"), []byte("mp4"), 0644); err != nil {
		t.Fatal(err)
	}

	fb := NewFileBrowser(root)
	rec := httptest.NewRecorder()
	fb.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/filebrowser?path=&dirsOnly=1", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("root dirsOnly status = %d: %s", rec.Code, rec.Body.String())
	}
	var rootResp Response
	if err := json.Unmarshal(rec.Body.Bytes(), &rootResp); err != nil {
		t.Fatal(err)
	}
	if len(rootResp.Dirs) != 1 || rootResp.Dirs[0].Name != "exports" {
		t.Fatalf("root dirsOnly Dirs = %+v, want [exports]", rootResp.Dirs)
	}
	if len(rootResp.Timelapses) != 0 || len(rootResp.Videos) != 0 {
		t.Fatalf("dirsOnly should omit media, got timelapses=%d videos=%d", len(rootResp.Timelapses), len(rootResp.Videos))
	}
	if rootResp.Dirs[0].Timelapse != nil {
		t.Fatalf("dirsOnly should not populate child Timelapse preview")
	}

	// Subdirectory dirsOnly returns ExistingFiles for accurate collision checks.
	rec2 := httptest.NewRecorder()
	fb.ServeHTTP(rec2, httptest.NewRequest(http.MethodGet, "/filebrowser?path=exports&dirsOnly=1", nil))
	if rec2.Code != http.StatusOK {
		t.Fatalf("exports dirsOnly status = %d: %s", rec2.Code, rec2.Body.String())
	}
	var subResp Response
	if err := json.Unmarshal(rec2.Body.Bytes(), &subResp); err != nil {
		t.Fatal(err)
	}
	if len(subResp.Dirs) != 1 || subResp.Dirs[0].Name != "2026" {
		t.Fatalf("exports dirsOnly Dirs = %+v, want [2026]", subResp.Dirs)
	}
	if len(subResp.ExistingFiles) != 1 || subResp.ExistingFiles[0] != "existing.mp4" {
		t.Fatalf("exports ExistingFiles = %v, want [existing.mp4]", subResp.ExistingFiles)
	}
}

func TestFileBrowserMkdir(t *testing.T) {
	root := t.TempDir()
	fb := NewFileBrowser(root)

	// Prime the directory cache at root first so we also test cache invalidation.
	primeRec := httptest.NewRecorder()
	fb.ServeHTTP(primeRec, httptest.NewRequest(http.MethodGet, "/filebrowser?path=&dirsOnly=1", nil))
	if primeRec.Code != http.StatusOK {
		t.Fatalf("prime status = %d", primeRec.Code)
	}

	postMkdir := func(parent, name string) *httptest.ResponseRecorder {
		form := url.Values{}
		form.Set("parent", parent)
		form.Set("name", name)
		req := httptest.NewRequest(http.MethodPost, "/filebrowser-mkdir", strings.NewReader(form.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		rec := httptest.NewRecorder()
		fb.ServeMkdir(rec, req)
		return rec
	}

	// GET is rejected.
	getRec := httptest.NewRecorder()
	fb.ServeMkdir(getRec, httptest.NewRequest(http.MethodGet, "/filebrowser-mkdir", nil))
	if getRec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET status = %d, want 405", getRec.Code)
	}

	// Valid creation at root.
	rec := postMkdir("", "exports")
	if rec.Code != http.StatusOK {
		t.Fatalf("create exports status = %d: %s", rec.Code, rec.Body.String())
	}
	var created struct {
		Path string
		Name string
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.Path != "exports" || created.Name != "exports" {
		t.Fatalf("created = %+v, want Path=exports Name=exports", created)
	}
	if info, err := os.Stat(filepath.Join(root, "exports")); err != nil || !info.IsDir() {
		t.Fatalf("expected directory on disk, stat=(%v, %v)", info, err)
	}

	// Immediate browse must see the new folder (cache invalidated).
	afterRec := httptest.NewRecorder()
	fb.ServeHTTP(afterRec, httptest.NewRequest(http.MethodGet, "/filebrowser?path=&dirsOnly=1", nil))
	var afterResp Response
	if err := json.Unmarshal(afterRec.Body.Bytes(), &afterResp); err != nil {
		t.Fatal(err)
	}
	if len(afterResp.Dirs) != 1 || afterResp.Dirs[0].Name != "exports" {
		t.Fatalf("after mkdir Dirs = %+v, want [exports]", afterResp.Dirs)
	}

	// Nested creation inside exports.
	recNested := postMkdir("exports", "May 2026")
	if recNested.Code != http.StatusOK {
		t.Fatalf("create nested status = %d: %s", recNested.Code, recNested.Body.String())
	}
	if err := json.Unmarshal(recNested.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.Path != "exports/May 2026" {
		t.Fatalf("nested created Path = %q, want %q", created.Path, "exports/May 2026")
	}

	// Duplicate returns 409 Conflict.
	dupRec := postMkdir("", "exports")
	if dupRec.Code != http.StatusConflict {
		t.Fatalf("duplicate status = %d, want 409", dupRec.Code)
	}

	// Invalid folder names rejected with 400.
	badNames := []string{"", "   ", ".", "..", ".hidden", "a/b", `a\b`, "a:b", "a*b", "a?b", "foo.", "CON", "aux"}
	for _, bad := range badNames {
		r := postMkdir("", bad)
		if r.Code != http.StatusBadRequest {
			t.Fatalf("bad folder name %q status = %d, want 400 (body=%q)", bad, r.Code, r.Body.String())
		}
	}

	// Traversal parent rejected.
	travRec := postMkdir("../outside", "evil")
	if travRec.Code != http.StatusBadRequest {
		t.Fatalf("traversal parent status = %d, want 400", travRec.Code)
	}
}

func TestResolveDirPathAndOutputPathSafety(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()

	if err := os.MkdirAll(filepath.Join(root, "exports", "2026"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "file.txt"), []byte("hi"), 0644); err != nil {
		t.Fatal(err)
	}
	// Symlink inside root pointing outside root.
	symlinkEscape := filepath.Join(root, "escape_link")
	if err := os.Symlink(outside, symlinkEscape); err != nil {
		t.Skipf("symlinks unsupported: %v", err)
	}

	fb := NewFileBrowser(root)

	// Root forms resolve cleanly to root.
	for _, raw := range []string{"", ".", "/"} {
		got, err := fb.ResolveDirPath(raw)
		if err != nil {
			t.Fatalf("ResolveDirPath(%q) err = %v", raw, err)
		}
		if filepath.Clean(got) != filepath.Clean(root) {
			t.Fatalf("ResolveDirPath(%q) = %q, want %q", raw, got, root)
		}
	}

	// Valid subdir.
	gotSub, err := fb.ResolveDirPath("exports/2026")
	if err != nil {
		t.Fatalf("ResolveDirPath(exports/2026) err = %v", err)
	}
	if gotSub != filepath.Join(root, "exports", "2026") {
		t.Fatalf("gotSub = %q", gotSub)
	}

	// Rejections: non-existent, file (not dir), traversal, symlink escape.
	for _, badDir := range []string{"missing", "file.txt", "..", "../outside", "exports/../../outside", "escape_link"} {
		if got, err := fb.ResolveDirPath(badDir); err == nil {
			t.Fatalf("ResolveDirPath(%q) unexpectedly succeeded: %q", badDir, got)
		}
	}

	// ResolveDirOutputPath valid & invalid filenames.
	out, err := fb.ResolveDirOutputPath("exports/2026", "clip.mp4")
	if err != nil {
		t.Fatalf("ResolveDirOutputPath valid: %v", err)
	}
	if out != filepath.Join(root, "exports", "2026", "clip.mp4") {
		t.Fatalf("out = %q", out)
	}
	// Empty base resolves to directory itself; invalid bases are rejected.
	outDirOnly, err := fb.ResolveDirOutputPath("exports/2026", "")
	if err != nil || outDirOnly != filepath.Join(root, "exports", "2026") {
		t.Fatalf("ResolveDirOutputPath empty base = (%q, %v)", outDirOnly, err)
	}
	for _, badBase := range []string{".", "..", "sub/clip.mp4", `sub\clip.mp4`, "../clip.mp4"} {
		if got, err := fb.ResolveDirOutputPath("exports/2026", badBase); err == nil {
			t.Fatalf("ResolveDirOutputPath base %q unexpectedly succeeded: %q", badBase, got)
		}
	}
}

func TestLogHostOutputDirAndSafety(t *testing.T) {
	root := t.TempDir()
	seqDir := filepath.Join(root, "seq")
	expDir := filepath.Join(root, "exports")
	if err := os.MkdirAll(seqDir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(expDir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(seqDir, "G000001.JPG"), []byte("img"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(seqDir, "seq.mp4.log"), []byte("legacy-log"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(expDir, "custom.mp4.log"), []byte("custom-dir-log"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "root.mp4.log"), []byte("root-dir-log"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "secret.txt"), []byte("top-secret"), 0644); err != nil {
		t.Fatal(err)
	}

	lh := &LogHost{Browser: NewFileBrowser(root)}

	// 1. Custom dir log
	rec := httptest.NewRecorder()
	lh.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/log?dir=exports&name=custom.mp4.log", nil))
	if rec.Code != http.StatusOK || rec.Body.String() != "custom-dir-log" {
		t.Fatalf("custom dir log: status=%d body=%q", rec.Code, rec.Body.String())
	}

	// 2. Explicit media root (dir=.)
	recRoot := httptest.NewRecorder()
	lh.ServeHTTP(recRoot, httptest.NewRequest(http.MethodGet, "/log?dir=.&name=root.mp4.log", nil))
	if recRoot.Code != http.StatusOK || recRoot.Body.String() != "root-dir-log" {
		t.Fatalf("root dir log: status=%d body=%q", recRoot.Code, recRoot.Body.String())
	}

	// 3. Legacy source-relative log
	recLegacy := httptest.NewRecorder()
	lh.ServeHTTP(recLegacy, httptest.NewRequest(http.MethodGet, "/log?path=seq/G000001.JPG&name=seq.mp4.log", nil))
	if recLegacy.Code != http.StatusOK || recLegacy.Body.String() != "legacy-log" {
		t.Fatalf("legacy log: status=%d body=%q", recLegacy.Code, recLegacy.Body.String())
	}

	// 4. Multipart fallback after source frames are deleted
	_ = os.Remove(filepath.Join(seqDir, "G000001.JPG"))
	recFallback := httptest.NewRecorder()
	lh.ServeHTTP(recFallback, httptest.NewRequest(http.MethodGet, "/log?path=seq/G000001.JPG,seq2/G000001.JPG&name=seq.mp4.log", nil))
	if recFallback.Code != http.StatusOK || recFallback.Body.String() != "legacy-log" {
		t.Fatalf("multipart fallback log: status=%d body=%q", recFallback.Code, recFallback.Body.String())
	}

	// 5. Reject non-.log and traversal attempts
	for _, rawURL := range []string{
		"/log?dir=exports&name=../root.mp4.log",
		"/log?dir=..&name=root.mp4.log",
		"/log?dir=.&name=secret.txt",
		"/log?path=seq/G000001.JPG&name=sub/seq.mp4.log",
	} {
		r := httptest.NewRecorder()
		lh.ServeHTTP(r, httptest.NewRequest(http.MethodGet, rawURL, nil))
		if r.Code == http.StatusOK {
			t.Fatalf("unsafe log request %q unexpectedly returned 200: %q", rawURL, r.Body.String())
		}
	}
}

func TestBadCameraClockModTimeHeuristic(t *testing.T) {
	now := time.Date(2026, 12, 5, 15, 0, 0, 0, time.UTC)
	dirTime := time.Date(2026, 12, 2, 18, 27, 18, 0, time.UTC)

	cases := []struct {
		name     string
		fileTime time.Time
		fallback time.Time
		want     time.Time
	}{
		{
			name:     "gopro_2016_rtc_reset_falls_back_to_dir",
			fileTime: time.Date(2016, 1, 1, 13, 10, 36, 0, time.UTC), // 2016-01-01 05:10:36 -0800
			fallback: dirTime,
			want:     dirTime,
		},
		{
			name:     "asia_tz_2016_rtc_reset_falls_back_to_dir",
			fileTime: time.Date(2015, 12, 31, 15, 10, 0, 0, time.UTC), // 2016-01-01 00:10 +0900
			fallback: dirTime,
			want:     dirTime,
		},
		{
			name:     "fat32_1980_epoch_falls_back_to_dir",
			fileTime: time.Date(1980, 1, 1, 0, 0, 0, 0, time.UTC),
			fallback: dirTime,
			want:     dirTime,
		},
		{
			name:     "canon_2000_reset_falls_back_to_dir",
			fileTime: time.Date(2000, 1, 1, 12, 0, 0, 0, time.UTC),
			fallback: dirTime,
			want:     dirTime,
		},
		{
			name:     "future_clock_falls_back_to_dir",
			fileTime: now.Add(30 * 24 * time.Hour),
			fallback: dirTime,
			want:     dirTime,
		},
		{
			name:     "real_old_archive_midyear_is_preserved",
			fileTime: time.Date(2016, 7, 14, 19, 30, 0, 0, time.UTC),
			fallback: dirTime,
			want:     time.Date(2016, 7, 14, 19, 30, 0, 0, time.UTC),
		},
		{
			name:     "recent_jan2_shoot_is_preserved",
			fileTime: time.Date(2026, 1, 2, 10, 0, 0, 0, time.UTC),
			fallback: time.Date(2026, 1, 3, 10, 0, 0, 0, time.UTC),
			want:     time.Date(2026, 1, 2, 10, 0, 0, 0, time.UTC),
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := effectiveMediaModTime(tc.fileTime, tc.fallback, now)
			if !got.Equal(tc.want) {
				t.Fatalf("effectiveMediaModTime(%v, %v) = %v, want %v", tc.fileTime, tc.fallback, got, tc.want)
			}
		})
	}

	// End-to-end FileBrowser verification: sequence stamped 2016-01-01 inside a 2026-12-02 folder
	// reports the folder's 2026-12-02 mtime instead of Jan 1, 2016.
	root := t.TempDir()
	seqDir := filepath.Join(root, "03")
	if err := os.MkdirAll(seqDir, 0755); err != nil {
		t.Fatal(err)
	}
	badGoProTime := time.Date(2016, 1, 1, 13, 10, 36, 0, time.UTC)
	for _, name := range []string{"G0012198.JPG", "G0012199.JPG"} {
		full := filepath.Join(seqDir, name)
		if err := os.WriteFile(full, []byte("jpegdata"), 0644); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(full, badGoProTime, badGoProTime); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Chtimes(seqDir, dirTime, dirTime); err != nil {
		t.Fatal(err)
	}

	fb := NewFileBrowser(root)
	fb.BrowseProbeBudget = 30 * time.Second
	fb.ChildProbeBudget = 30 * time.Second

	rec := httptest.NewRecorder()
	fb.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/filebrowser?path=03", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body.String())
	}
	var resp Response
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.Timelapses) != 1 {
		t.Fatalf("len(Timelapses) = %d, want 1", len(resp.Timelapses))
	}
	gotTime, err := time.Parse(time.RFC3339, resp.Timelapses[0].ModTime)
	if err != nil {
		t.Fatalf("parse ModTime %q: %v", resp.Timelapses[0].ModTime, err)
	}
	if !gotTime.Equal(dirTime) {
		t.Fatalf("GoPro reset sequence ModTime = %v, want fallback %v", gotTime, dirTime)
	}
}
