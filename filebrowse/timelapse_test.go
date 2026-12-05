package filebrowse

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"testing"
	"time"
)

func TestExistingOutputFiles(t *testing.T) {
	dir := t.TempDir()
	files := []string{
		"G0011473.JPG",
		"G0011474.JPG",
		"01.mp4",
		"01 (2).mp4",
		"01.mp4.log",
		"renamed_000000.jpg",
		"renamed_000001.jpg",
		"notes.txt",
	}
	for _, f := range files {
		if err := os.WriteFile(filepath.Join(dir, f), []byte("x"), 0644); err != nil {
			t.Fatalf("write %s: %v", f, err)
		}
	}
	if err := os.Mkdir(filepath.Join(dir, "subdir.mp4"), 0755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}

	got := existingOutputFiles(dir)
	sort.Strings(got)
	want := []string{"01 (2).mp4", "01.mp4", "renamed_000000.jpg"}
	if len(got) != len(want) {
		t.Fatalf("existingOutputFiles = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("existingOutputFiles[%d] = %q, want %q (all=%v)", i, got[i], want[i], got)
		}
	}
}

func TestFileBrowserResponseIncludesOpenPathPrefix(t *testing.T) {
	dir := t.TempDir()
	fb := NewFileBrowser(dir)
	fb.OpenPathPrefix = `Z:\`

	rec := httptest.NewRecorder()
	fb.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/filebrowser?path=", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	var resp Response
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if resp.OpenPathPrefix != `Z:\` {
		t.Fatalf("OpenPathPrefix = %q, want %q", resp.OpenPathPrefix, `Z:\`)
	}
}

func TestFileBrowserOneLevelDirectoryPreviews(t *testing.T) {
	root := t.TempDir()

	writeFile := func(rel string) {
		t.Helper()
		full := filepath.Join(root, rel)
		if err := os.MkdirAll(filepath.Dir(full), 0755); err != nil {
			t.Fatalf("mkdir %s: %v", rel, err)
		}
		if err := os.WriteFile(full, []byte("x"), 0644); err != nil {
			t.Fatalf("write %s: %v", rel, err)
		}
	}

	// 01: single image sequence + mp4 (should populate Timelapse preview)
	writeFile("01/G0010001.JPG")
	writeFile("01/G0010002.JPG")
	writeFile("01/G0010003.JPG")
	writeFile("01/01.mp4")

	// 02: two image sequences (gap in frame numbers -> should NOT populate Timelapse)
	writeFile("02/G0020001.JPG")
	writeFile("02/G0020002.JPG")
	writeFile("02/G0020010.JPG")
	writeFile("02/G0020011.JPG")

	// 03: single image sequence + 2 visible subfolders + 1 hidden subfolder
	writeFile("03/IMG_0100.jpg")
	writeFile("03/IMG_0101.jpg")
	if err := os.MkdirAll(filepath.Join(root, "03/raw"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "03/exports"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "03/.hidden"), 0755); err != nil {
		t.Fatal(err)
	}

	// 04: only a nested subfolder that contains a single sequence (must NOT recurse 2 levels)
	writeFile("04/nested/G0040001.JPG")
	writeFile("04/nested/G0040002.JPG")

	// 05: empty directory
	if err := os.MkdirAll(filepath.Join(root, "05"), 0755); err != nil {
		t.Fatal(err)
	}

	fb := NewFileBrowser(root)
	fb.BrowseProbeBudget = 30 * time.Second
	fb.ChildProbeBudget = 30 * time.Second
	rec := httptest.NewRecorder()
	fb.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/filebrowser?path=", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200: %s", rec.Code, rec.Body.String())
	}

	var resp Response
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}

	byName := make(map[string]*Directory, len(resp.Dirs))
	for _, d := range resp.Dirs {
		byName[d.Name] = d
	}
	if len(resp.Dirs) != 5 {
		t.Fatalf("len(Dirs) = %d, want 5", len(resp.Dirs))
	}

	// 01: single sequence
	d01 := byName["01"]
	if d01.TimelapseCount != 1 || d01.SubdirCount != 0 || d01.Timelapse == nil {
		t.Fatalf("01 = %+v, want TimelapseCount=1, SubdirCount=0, Timelapse!=nil", d01)
	}
	if d01.Timelapse.Path != "01/G0010001.JPG" || d01.Timelapse.Count != 3 || d01.Timelapse.ParentPath != "01" {
		t.Fatalf("01.Timelapse = %+v, want Path=01/G0010001.JPG Count=3 ParentPath=01", d01.Timelapse)
	}

	// Verify GetTimelapse resolves the previewed child path directly.
	tl, err := fb.GetTimelapse(d01.Timelapse.Path)
	if err != nil {
		t.Fatalf("GetTimelapse(%q): %v", d01.Timelapse.Path, err)
	}
	if tl.ImageCount() != 3 {
		t.Fatalf("GetTimelapse ImageCount = %d, want 3", tl.ImageCount())
	}

	// 02: multiple sequences -> must click into it
	d02 := byName["02"]
	if d02.TimelapseCount != 2 || d02.SubdirCount != 0 || d02.Timelapse != nil {
		t.Fatalf("02 = %+v, want TimelapseCount=2, SubdirCount=0, Timelapse==nil", d02)
	}

	// 03: single sequence + 2 visible subdirs
	d03 := byName["03"]
	if d03.TimelapseCount != 1 || d03.SubdirCount != 2 || d03.Timelapse == nil {
		t.Fatalf("03 = %+v, want TimelapseCount=1, SubdirCount=2, Timelapse!=nil", d03)
	}
	if d03.Timelapse.Path != "03/IMG_0100.jpg" || d03.Timelapse.Count != 2 {
		t.Fatalf("03.Timelapse = %+v, want Path=03/IMG_0100.jpg Count=2", d03.Timelapse)
	}

	// 04: 2-level nested sequence must NOT be promoted
	d04 := byName["04"]
	if d04.TimelapseCount != 0 || d04.SubdirCount != 1 || d04.Timelapse != nil {
		t.Fatalf("04 = %+v, want TimelapseCount=0, SubdirCount=1, Timelapse==nil", d04)
	}

	// 05: empty
	d05 := byName["05"]
	if d05.TimelapseCount != 0 || d05.SubdirCount != 0 || d05.Timelapse != nil {
		t.Fatalf("05 = %+v, want TimelapseCount=0, SubdirCount=0, Timelapse==nil", d05)
	}
}

func TestIsWithinRoot(t *testing.T) {
	if !isWithinRoot("/mnt/fsroot", "/mnt/fsroot") {
		t.Fatal("exact root should be allowed")
	}
	if !isWithinRoot("/mnt/fsroot", "/mnt/fsroot/01") {
		t.Fatal("child path should be allowed")
	}
	if isWithinRoot("/mnt/fsroot", "/mnt/fsroot-evil") {
		t.Fatal("sibling prefix path must be rejected")
	}
	if !isWithinRoot("/", "/etc") {
		t.Fatal("child of / should be allowed when root is /")
	}
}

func TestParseDriveAPIPath(t *testing.T) {
	tests := []struct {
		in      string
		drive   string
		parts   []string
		wantOK  bool
		wantAPI string
	}{
		{"C:", "C", nil, true, "C:"},
		{"c:/", "C", nil, true, "C:"},
		{`d:\Users\jeff\01`, "D", []string{"Users", "jeff", "01"}, true, "D:/Users/jeff/01"},
		{"Z:/trips/2026/", "Z", []string{"trips", "2026"}, true, "Z:/trips/2026"},
		{"C:/Users/../Windows", "", nil, false, ""},
		{"relative/path", "", nil, false, ""},
		{"1:/bad", "", nil, false, ""},
		{"C:bad", "", nil, false, ""},
	}
	for _, tc := range tests {
		drv, parts, ok := parseDriveAPIPath(tc.in)
		if ok != tc.wantOK {
			t.Errorf("parseDriveAPIPath(%q) ok = %v, want %v", tc.in, ok, tc.wantOK)
			continue
		}
		if !ok {
			continue
		}
		if drv != tc.drive {
			t.Errorf("parseDriveAPIPath(%q) drive = %q, want %q", tc.in, drv, tc.drive)
		}
		if gotAPI := formatDriveAPIPath(drv, parts); gotAPI != tc.wantAPI {
			t.Errorf("formatDriveAPIPath(%q) = %q, want %q", tc.in, gotAPI, tc.wantAPI)
		}
	}
}

func TestResolveOutputPath(t *testing.T) {
	fb := NewFileBrowser("/mnt/fsroot")
	got := fb.ResolveOutputPath("trips/01/G0010001.JPG", "01.mp4")
	want := filepath.Join("/mnt/fsroot", "trips", "01", "01.mp4")
	if got != want {
		t.Fatalf("ResolveOutputPath standard = %q, want %q", got, want)
	}

	gotDir := fb.ResolveOutputPath("01/G0010001.JPG", "")
	wantDir := filepath.Join("/mnt/fsroot", "01")
	if gotDir != wantDir {
		t.Fatalf("ResolveOutputPath dir = %q, want %q", gotDir, wantDir)
	}
}
