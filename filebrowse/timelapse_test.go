package filebrowse

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"testing"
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
