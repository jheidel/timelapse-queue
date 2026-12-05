package engine

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"timelapse-queue/filebrowse"
)

func TestJobQueueLocalFSOutputSystemPath(t *testing.T) {
	root := t.TempDir()
	seqDir := filepath.Join(root, "01")
	if err := os.MkdirAll(seqDir, 0755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"G0010001.JPG", "G0010002.JPG"} {
		if err := os.WriteFile(filepath.Join(seqDir, name), []byte("x"), 0644); err != nil {
			t.Fatal(err)
		}
	}

	fb := filebrowse.NewFileBrowser(root)
	fb.LocalFS = true

	tl, err := fb.GetTimelapse("01/G0010001.JPG")
	if err != nil {
		t.Fatalf("GetTimelapse: %v", err)
	}

	jq := NewJobQueue()
	jq.browser = fb
	jq.LocalFS = true
	jq.convertFn = func(ctx context.Context, cfg Config, tl filebrowse.ITimelapse, progress chan<- int) error {
		defer close(progress)
		return nil
	}

	stop := startTestLoop(t, jq)

	cfg := &baseConfig{
		Path:       "01/G0010001.JPG",
		OutputName: "sunrise",
	}
	jq.AddJob(cfg, tl)

	got := waitForState(t, jq, 0, StateDone)
	stop()

	want := filepath.Join(seqDir, "sunrise.mp4")
	if got.OutputSystemPath != want {
		t.Fatalf("OutputSystemPath = %q, want %q", got.OutputSystemPath, want)
	}
}

func TestJobQueueGracefulShutdownMarksActiveInterrupted(t *testing.T) {
	root := t.TempDir()
	seqDir := filepath.Join(root, "01")
	if err := os.MkdirAll(seqDir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(seqDir, "G0010001.JPG"), []byte("x"), 0644); err != nil {
		t.Fatal(err)
	}

	fb := filebrowse.NewFileBrowser(root)
	tl, err := fb.GetTimelapse("01/G0010001.JPG")
	if err != nil {
		t.Fatalf("GetTimelapse: %v", err)
	}

	dbPath := filepath.Join(t.TempDir(), "queue.db")
	store, err := OpenJobStore(dbPath)
	if err != nil {
		t.Fatalf("OpenJobStore: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })

	jq, err := NewJobQueueWithStore(store, fb)
	if err != nil {
		t.Fatalf("NewJobQueueWithStore: %v", err)
	}

	started := make(chan struct{})
	canceled := make(chan struct{})
	jq.convertFn = func(ctx context.Context, cfg Config, tl filebrowse.ITimelapse, progress chan<- int) error {
		defer close(progress)
		close(started)
		<-ctx.Done()
		close(canceled)
		return ctx.Err()
	}

	stop := startTestLoop(t, jq)

	jq.AddJob(&baseConfig{Path: "01/G0010001.JPG", OutputName: "clip"}, tl)
	<-started

	stop()
	select {
	case <-canceled:
	case <-time.After(30 * time.Second):
		t.Fatal("active job was not canceled on shutdown")
	}

	records, err := store.LoadAll()
	if err != nil {
		t.Fatalf("LoadAll: %v", err)
	}
	if len(records) != 1 || records[0].State != string(StateInterrupted) {
		t.Fatalf("persisted records = %+v, want 1 interrupted job", records)
	}
}
