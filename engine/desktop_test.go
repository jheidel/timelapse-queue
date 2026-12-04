package engine

import (
	"context"
	"encoding/json"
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
		return nil
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		jq.Loop(ctx)
	}()

	cfg := &baseConfig{
		Path:       "01/G0010001.JPG",
		OutputName: "sunrise",
	}
	jq.AddJob(cfg, tl)

	// Poll until done.
	deadline := time.Now().Add(2 * time.Second)
	var gotPath string
	for time.Now().Before(deadline) {
		ch := make(chan *jsonResp)
		jq.serialc <- ch
		resp := <-ch
		var parsed struct {
			Queue []struct {
				State            jobState
				OutputSystemPath string
			}
		}
		if err := json.Unmarshal(resp.Result, &parsed); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if len(parsed.Queue) == 1 && parsed.Queue[0].State == StateDone {
			gotPath = parsed.Queue[0].OutputSystemPath
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	cancel()
	<-done

	want := filepath.Join(seqDir, "sunrise.mp4")
	if gotPath != want {
		t.Fatalf("OutputSystemPath = %q, want %q", gotPath, want)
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
	defer store.Close()

	jq, err := NewJobQueueWithStore(store, fb)
	if err != nil {
		t.Fatalf("NewJobQueueWithStore: %v", err)
	}

	started := make(chan struct{})
	canceled := make(chan struct{})
	jq.convertFn = func(ctx context.Context, cfg Config, tl filebrowse.ITimelapse, progress chan<- int) error {
		close(started)
		<-ctx.Done()
		close(canceled)
		return ctx.Err()
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		jq.Loop(ctx)
	}()

	jq.AddJob(&baseConfig{Path: "01/G0010001.JPG", OutputName: "clip"}, tl)
	<-started

	cancel()
	select {
	case <-canceled:
	case <-time.After(2 * time.Second):
		t.Fatal("active job was not canceled on shutdown")
	}
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("queue loop did not exit promptly")
	}

	records, err := store.LoadAll()
	if err != nil {
		t.Fatalf("LoadAll: %v", err)
	}
	if len(records) != 1 || records[0].State != string(StateInterrupted) {
		t.Fatalf("persisted records = %+v, want 1 interrupted job", records)
	}
}
