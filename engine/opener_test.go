package engine

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"timelapse-queue/filebrowse"
)

func TestFormatSystemPathWindowsAndLinux(t *testing.T) {
	cases := []struct {
		prefix   string
		relDir   string
		filename string
		want     string
	}{
		{`Z:\`, "01/", "cascade sunrise.mp4", `Z:\01\cascade sunrise.mp4`},
		{`Z:`, "01", "cascade sunrise.mp4", `Z:\01\cascade sunrise.mp4`},
		{`Z:/timelapses`, "deep/sub/", "out.mp4", `Z:\timelapses\deep\sub\out.mp4`},
		{`\\nas\timelapses\`, "01/", "out.mp4", `\\nas\timelapses\01\out.mp4`},
		{`\\nas\timelapses`, "", "out.mp4", `\\nas\timelapses\out.mp4`},
		{"/media/timelapses/", "01/", "cascade sunrise.mp4", "/media/timelapses/01/cascade sunrise.mp4"},
		{"/media/timelapses", "deep/sub", "out.mp4", "/media/timelapses/deep/sub/out.mp4"},
		{"/media/timelapses/", ".", "out.mp4", "/media/timelapses/out.mp4"},
		{"", "01/", "out.mp4", ""},
		{`Z:\`, "01/", "", ""},
	}
	for _, tc := range cases {
		got := FormatSystemPath(tc.prefix, tc.relDir, tc.filename)
		if got != tc.want {
			t.Errorf("FormatSystemPath(%q, %q, %q) = %q, want %q", tc.prefix, tc.relDir, tc.filename, got, tc.want)
		}
	}
}

func TestOpenerScriptsAndHandlers(t *testing.T) {
	// Windows script with Windows prefix
	win := WindowsOpenerScript(`Z:\`)
	if !strings.Contains(win, "\r\n") {
		t.Fatalf("Windows script should use CRLF line endings")
	}
	if !strings.Contains(win, `var allowedPrefix = "Z:\\";`) {
		t.Fatalf("Windows script missing escaped prefix: %s", win)
	}
	if !strings.Contains(win, `shell.ShellExecute(target, "", "", "open", 1);`) {
		t.Fatalf("Windows script missing ShellExecute call")
	}
	if !strings.Contains(win, `HKCU\Software\Classes\tqopen`) {
		t.Fatalf("Windows script missing HKCU protocol registration")
	}
	if !strings.Contains(win, `//E:JScript`) {
		t.Fatalf("Windows script missing explicit //E:JScript engine flag")
	}
	if !strings.Contains(win, `"FriendlyAppName" /d "Timelapse Queue Video Opener"`) {
		t.Fatalf("Windows script missing FriendlyAppName registration")
	}

	// Windows script with Unicode folder prefix escapes non-ASCII cleanly for WScript JScript.
	winUni := WindowsOpenerScript(`Z:\Café\`)
	if !strings.Contains(winUni, `var allowedPrefix = "Z:\\Caf\u00e9\\";`) {
		t.Fatalf("Windows script did not ASCII-escape Unicode prefix cleanly: %s", winUni)
	}

	// Windows script with Linux prefix leaves allowedPrefix empty (still validates .mp4)
	winLinuxPrefix := WindowsOpenerScript("/media/timelapses/")
	if !strings.Contains(winLinuxPrefix, `var allowedPrefix = "";`) {
		t.Fatalf("Windows script with Linux prefix should not lock to POSIX prefix")
	}

	// Linux script with Linux prefix
	lin := LinuxOpenerScript("/media/timelapses")
	if strings.Contains(lin, "%!(") {
		t.Fatalf("Linux script contains fmt formatting artifacts: %s", lin)
	}
	if !strings.Contains(lin, `ALLOWED_PREFIX='/media/timelapses/'`) {
		t.Fatalf("Linux script missing normalized prefix")
	}
	if !strings.Contains(lin, `Exec=$HANDLER %u`) {
		t.Fatalf("Linux desktop entry missing %%u placeholder")
	}
	if !strings.Contains(lin, `systemctl --user show-environment`) {
		t.Fatalf("Linux script missing Wayland/systemd DISPLAY recovery")
	}

	// Mac script with POSIX prefix
	mac := MacOpenerScript("/Volumes/timelapses")
	if strings.Contains(mac, "%!(") {
		t.Fatalf("Mac script contains fmt formatting artifacts: %s", mac)
	}
	if !strings.Contains(mac, `ALLOWED_PREFIX='/Volumes/timelapses/'`) {
		t.Fatalf("Mac script missing normalized prefix")
	}
	if !strings.Contains(mac, `osacompile`) || !strings.Contains(mac, `CFBundleURLSchemes`) || !strings.Contains(mac, `codesign`) {
		t.Fatalf("Mac script missing required bundle/signing commands")
	}

	// HTTP endpoints
	h := &OpenerHandler{OpenPathPrefix: `Z:\`}
	recWin := httptest.NewRecorder()
	h.ServeWindows(recWin, httptest.NewRequest(http.MethodGet, "/opener/windows", nil))
	if recWin.Code != http.StatusOK || !strings.Contains(recWin.Header().Get("Content-Disposition"), "Install-Timelapse-Opener.cmd") {
		t.Fatalf("ServeWindows unexpected response: code=%d cd=%q", recWin.Code, recWin.Header().Get("Content-Disposition"))
	}

	recMac := httptest.NewRecorder()
	h.ServeMac(recMac, httptest.NewRequest(http.MethodGet, "/opener/macos", nil))
	if recMac.Code != http.StatusOK || !strings.Contains(recMac.Header().Get("Content-Disposition"), "install-timelapse-opener-mac.sh") {
		t.Fatalf("ServeMac unexpected response: code=%d cd=%q", recMac.Code, recMac.Header().Get("Content-Disposition"))
	}

	recLin := httptest.NewRecorder()
	h.ServeLinux(recLin, httptest.NewRequest(http.MethodGet, "/opener/linux", nil))
	if recLin.Code != http.StatusOK || !strings.Contains(recLin.Header().Get("Content-Disposition"), "install-timelapse-opener.sh") {
		t.Fatalf("ServeLinux unexpected response: code=%d cd=%q", recLin.Code, recLin.Header().Get("Content-Disposition"))
	}
}

func TestDeleteJobFilesAndOutputSystemPath(t *testing.T) {
	fb, tlPath := setupTestMedia(t)
	dbPath := filepath.Join(t.TempDir(), "state", "queue.db")
	store, err := OpenJobStore(dbPath)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })

	q, err := NewJobQueueWithStore(store, fb)
	if err != nil {
		t.Fatalf("new queue: %v", err)
	}
	q.SetOpenPathPrefix(`Z:\`)

	q.convertFn = func(ctx context.Context, config Config, timelapse filebrowse.ITimelapse, progress chan<- int) error {
		defer close(progress)
		if config.GetFilename() == "blocking.mp4" {
			<-ctx.Done()
			return ctx.Err()
		}
		if !config.GetConvertOptions().RenameOnly {
			if err := os.WriteFile(timelapse.GetOutputFullPath(config.GetFilename()), []byte("mp4data"), 0644); err != nil {
				return err
			}
		}
		if err := os.WriteFile(timelapse.GetOutputFullPath(config.GetDebugFilename()), []byte("logdata"), 0644); err != nil {
			return err
		}
		select {
		case progress <- 100:
		case <-ctx.Done():
			return ctx.Err()
		}
		return nil
	}

	// Register loop cleanup AFTER store cleanup so LIFO cleanup stops the loop
	// completely before closing SQLite or deleting t.TempDir().
	startTestLoop(t, q)

	tl, err := fb.GetTimelapse(tlPath)
	if err != nil {
		t.Fatalf("get timelapse: %v", err)
	}

	// Job 1: normal MP4 job (done)
	q.AddJob(testConfig(tlPath, "sunset"), tl)
	waitForState(t, q, 1, StateDone)

	// Job 2: rename-only job (done)
	renameCfg := testConfig(tlPath, "renamed_")
	renameCfg.RenameOnly = true
	q.AddJob(renameCfg, tl)
	waitForState(t, q, 2, StateDone)

	// Job 3: active blocking job
	q.AddJob(testConfig(tlPath, "blocking"), tl)
	waitForState(t, q, 3, StateActive)

	// Job 4: pending job behind active job
	q.AddJob(testConfig(tlPath, "queued"), tl)
	waitForState(t, q, 4, StatePending)

	// Verify /queue JSON exposes OutputSystemPath ONLY for done MP4 job (ID 1).
	recQ := httptest.NewRecorder()
	q.ServeHTTP(recQ, httptest.NewRequest(http.MethodGet, "/queue", nil))
	var queueResp struct {
		OpenPathPrefix string
		Queue          []struct {
			ID               int
			OutputSystemPath string
		}
	}
	if err := json.Unmarshal(recQ.Body.Bytes(), &queueResp); err != nil {
		t.Fatalf("unmarshal queue: %v", err)
	}
	if queueResp.OpenPathPrefix != `Z:\` {
		t.Fatalf("OpenPathPrefix = %q, want %q", queueResp.OpenPathPrefix, `Z:\`)
	}
	for _, j := range queueResp.Queue {
		switch j.ID {
		case 1:
			if j.OutputSystemPath != `Z:\seq\sunset.mp4` {
				t.Fatalf("job 1 OutputSystemPath = %q, want %q", j.OutputSystemPath, `Z:\seq\sunset.mp4`)
			}
		case 2, 3, 4:
			if j.OutputSystemPath != "" {
				t.Fatalf("job %d should have empty OutputSystemPath, got %q", j.ID, j.OutputSystemPath)
			}
		}
	}

	// Delete on Rename job (ID 2) MUST be rejected.
	if rec := postOp(q.ServeDelete, "/queue-delete", 2); rec.Code != http.StatusBadRequest {
		t.Fatalf("delete rename job: status = %d, want 400", rec.Code)
	}
	// Delete on active job (ID 3) MUST be rejected.
	if rec := postOp(q.ServeDelete, "/queue-delete", 3); rec.Code != http.StatusBadRequest {
		t.Fatalf("delete active job: status = %d, want 400", rec.Code)
	}
	// Delete on pending job (ID 4) MUST be rejected.
	if rec := postOp(q.ServeDelete, "/queue-delete", 4); rec.Code != http.StatusBadRequest {
		t.Fatalf("delete pending job: status = %d, want 400", rec.Code)
	}

	// Delete on completed MP4 job (ID 1) deletes .mp4 + .mp4.log, preserves source JPEGs, and removes queue entry.
	mp4Path := tl.GetOutputFullPath("sunset.mp4")
	logPath := tl.GetOutputFullPath("sunset.mp4.log")
	srcJPEG := tl.GetOutputFullPath("G000001.JPG")
	if _, err := os.Stat(mp4Path); err != nil {
		t.Fatalf("expected %s to exist before delete", mp4Path)
	}
	if rec := postOp(q.ServeDelete, "/queue-delete", 1); rec.Code != http.StatusOK {
		t.Fatalf("delete done job 1: status = %d body=%s", rec.Code, rec.Body.String())
	}
	if _, err := os.Stat(mp4Path); !os.IsNotExist(err) {
		t.Fatalf("expected %s to be deleted, stat err=%v", mp4Path, err)
	}
	if _, err := os.Stat(logPath); !os.IsNotExist(err) {
		t.Fatalf("expected %s to be deleted, stat err=%v", logPath, err)
	}
	if _, err := os.Stat(srcJPEG); err != nil {
		t.Fatalf("source JPEG must NOT be deleted: %v", err)
	}

	// Confirm job 1 was removed from both in-memory queue and SQLite store.
	records, err := store.LoadAll()
	if err != nil {
		t.Fatalf("store LoadAll: %v", err)
	}
	for _, r := range records {
		if r.ID == 1 {
			t.Fatalf("job 1 should have been deleted from SQLite store")
		}
	}
}
