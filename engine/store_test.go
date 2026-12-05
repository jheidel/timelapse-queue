package engine

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"timelapse-queue/filebrowse"
)

func setupTestMedia(t *testing.T) (*filebrowse.FileBrowser, string) {
	t.Helper()
	root := t.TempDir()
	seqDir := filepath.Join(root, "seq")
	if err := os.MkdirAll(seqDir, 0755); err != nil {
		t.Fatalf("mkdir seq: %v", err)
	}
	for i := 1; i <= 5; i++ {
		p := filepath.Join(seqDir, "G00000"+strconv.Itoa(i)+".JPG")
		if err := os.WriteFile(p, []byte("fakejpeg"), 0644); err != nil {
			t.Fatalf("write fake jpeg: %v", err)
		}
	}
	return filebrowse.NewFileBrowser(root), "seq/G000001.JPG"
}

func testConfig(path, outputName string) *baseConfig {
	return &baseConfig{
		Path:              path,
		X:                 0,
		Y:                 0,
		Width:             1920,
		Height:            1080,
		OutputName:        outputName,
		StartFrame:        0,
		EndFrame:          4,
		FrameRate:         60,
		OutputProfileName: "1080p (1920x1080)",
	}
}

func startTestLoop(t *testing.T, q *JobQueue) func() {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		q.Loop(ctx)
	}()
	var once sync.Once
	stop := func() {
		once.Do(func() {
			cancel()
			select {
			case <-done:
			case <-time.After(30 * time.Second):
				t.Errorf("timed out waiting for JobQueue.Loop to stop")
			}
		})
	}
	t.Cleanup(stop)
	return stop
}

type queueJobSnapshot struct {
	ID               int
	State            jobState
	ExpectedFrames   int
	OutputSystemPath string
	Config           struct {
		OutputName string
	}
}

// waitForJob blocks until a job in q satisfies match, waking immediately on
// JobQueue state-change notifications instead of polling with time.Sleep.
func waitForJob(t *testing.T, q *JobQueue, timeout time.Duration, desc string, match func(queueJobSnapshot) bool) queueJobSnapshot {
	t.Helper()
	ch, unsub := q.SubscribeState()
	defer unsub()

	timer := time.NewTimer(timeout)
	defer timer.Stop()

	for {
		rec := httptest.NewRecorder()
		q.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/queue", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("/queue status = %d: %s", rec.Code, rec.Body.String())
		}
		var resp struct {
			Queue []queueJobSnapshot
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal queue: %v", err)
		}
		for _, j := range resp.Queue {
			if match(j) {
				return j
			}
		}
		select {
		case <-ch:
		case <-timer.C:
			t.Fatalf("timed out after %v waiting for %s (queue=%+v)", timeout, desc, resp.Queue)
		}
	}
}

func waitForState(t *testing.T, q *JobQueue, id int, want jobState) queueJobSnapshot {
	t.Helper()
	return waitForJob(t, q, 30*time.Second, "job "+strconv.Itoa(id)+" -> "+string(want), func(j queueJobSnapshot) bool {
		return j.ID == id && j.State == want
	})
}

func postOp(handler http.HandlerFunc, path string, id int) *httptest.ResponseRecorder {
	form := url.Values{"id": {strconv.Itoa(id)}}
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	rec := httptest.NewRecorder()
	handler(rec, req)
	return rec
}

func TestPersistenceRestartInterruptedAndResumePending(t *testing.T) {
	fb, tlPath := setupTestMedia(t)
	dbPath := filepath.Join(t.TempDir(), "state", "queue.db")

	// Session 1: job 1 blocks while active (simulating crash mid-encode), job 2 stays pending.
	store1, err := OpenJobStore(dbPath)
	if err != nil {
		t.Fatalf("OpenJobStore 1: %v", err)
	}
	q1, err := NewJobQueueWithStore(store1, fb)
	if err != nil {
		t.Fatalf("NewJobQueueWithStore 1: %v", err)
	}

	started := make(chan struct{})
	q1.convertFn = func(ctx context.Context, cfg Config, tl filebrowse.ITimelapse, progress chan<- int) error {
		defer close(progress)
		// Write a partial output file as FFmpeg would before crashing.
		_ = os.WriteFile(tl.GetOutputFullPath(cfg.GetFilename()), []byte("partial"), 0644)
		select {
		case progress <- 42:
		case <-ctx.Done():
			return ctx.Err()
		}
		close(started)
		<-ctx.Done()
		return errors.New("killed")
	}

	stop1 := startTestLoop(t, q1)

	tl, err := fb.GetTimelapse(tlPath)
	if err != nil {
		t.Fatalf("GetTimelapse: %v", err)
	}
	q1.AddJob(testConfig(tlPath, "job1"), tl)
	<-started
	q1.AddJob(testConfig(tlPath, "job2"), tl)
	waitForState(t, q1, 1, StateActive)
	waitForState(t, q1, 2, StatePending)

	// Stop loop cleanly, then set job 1 back to "active" in SQLite to simulate
	// an abrupt SIGKILL/power-loss crash where shutdown persistence never ran.
	stop1()
	if err := store1.db.Model(&JobRecord{}).Where("id = ?", 1).Update("state", string(StateActive)).Error; err != nil {
		t.Fatalf("simulate active crash state: %v", err)
	}
	if err := store1.Close(); err != nil {
		t.Fatalf("close store1: %v", err)
	}

	// Session 2: reopen DB. Job 1 should become "interrupted", job 2 ("pending") should auto-resume and finish!
	store2, err := OpenJobStore(dbPath)
	if err != nil {
		t.Fatalf("OpenJobStore 2: %v", err)
	}
	t.Cleanup(func() { _ = store2.Close() })

	q2, err := NewJobQueueWithStore(store2, fb)
	if err != nil {
		t.Fatalf("NewJobQueueWithStore 2: %v", err)
	}

	if len(q2.Queue) != 2 {
		t.Fatalf("expected 2 restored jobs, got %d", len(q2.Queue))
	}
	if q2.Queue[0].State != StateInterrupted {
		t.Fatalf("expected job 1 state %q after restart, got %q", StateInterrupted, q2.Queue[0].State)
	}
	if q2.Queue[1].State != StatePending {
		t.Fatalf("expected job 2 state %q after restart, got %q", StatePending, q2.Queue[1].State)
	}

	var mu sync.Mutex
	ranOutputs := []string{}
	q2.convertFn = func(ctx context.Context, cfg Config, tl filebrowse.ITimelapse, progress chan<- int) error {
		defer close(progress)
		// Verify partial file was cleaned up before retry!
		if _, err := os.Stat(tl.GetOutputFullPath(cfg.GetFilename())); err == nil {
			return errors.New("output file already exists")
		}
		mu.Lock()
		ranOutputs = append(ranOutputs, cfg.GetFilename())
		mu.Unlock()
		select {
		case progress <- 100:
		case <-ctx.Done():
			return ctx.Err()
		}
		return nil
	}

	startTestLoop(t, q2)

	// Job 2 should automatically start and finish while job 1 stays interrupted.
	waitForState(t, q2, 2, StateDone)
	waitForState(t, q2, 1, StateInterrupted)

	// Retry interrupted job 1 -> should remove partial file and succeed!
	if rec := postOp(q2.ServeRetry, "/queue-retry", 1); rec.Code != http.StatusOK {
		t.Fatalf("retry job 1 failed: status=%d body=%s", rec.Code, rec.Body.String())
	}
	waitForState(t, q2, 1, StateDone)

	// Retrying an already-done job should be rejected.
	if rec := postOp(q2.ServeRetry, "/queue-retry", 1); rec.Code == http.StatusOK {
		t.Fatalf("expected retry on done job to fail, got 200")
	}

	mu.Lock()
	defer mu.Unlock()
	if len(ranOutputs) != 2 || ranOutputs[0] != "job2.mp4" || ranOutputs[1] != "job1.mp4" {
		t.Fatalf("unexpected execution order: %v", ranOutputs)
	}
}

func TestRetryFailedAndRemovePersistence(t *testing.T) {
	fb, tlPath := setupTestMedia(t)
	dbPath := filepath.Join(t.TempDir(), "queue.db")

	store, err := OpenJobStore(dbPath)
	if err != nil {
		t.Fatalf("OpenJobStore: %v", err)
	}

	q, err := NewJobQueueWithStore(store, fb)
	if err != nil {
		t.Fatalf("NewJobQueueWithStore: %v", err)
	}

	attempts := 0
	q.convertFn = func(ctx context.Context, cfg Config, tl filebrowse.ITimelapse, progress chan<- int) error {
		defer close(progress)
		attempts++
		if attempts == 1 {
			return errors.New("simulated ffmpeg failure")
		}
		progress <- 100
		return nil
	}

	stop := startTestLoop(t, q)

	tl, _ := fb.GetTimelapse(tlPath)
	q.AddJob(testConfig(tlPath, "flaky"), tl)
	waitForState(t, q, 1, StateFailed)

	// Retry failed job -> should succeed on second attempt.
	if rec := postOp(q.ServeRetry, "/queue-retry", 1); rec.Code != http.StatusOK {
		t.Fatalf("retry failed job returned %d: %s", rec.Code, rec.Body.String())
	}
	waitForState(t, q, 1, StateDone)

	// Remove job and verify it does not return after restart.
	if rec := postOp(q.ServeRemove, "/queue-remove", 1); rec.Code != http.StatusOK {
		t.Fatalf("remove job returned %d: %s", rec.Code, rec.Body.String())
	}
	stop()
	store.Close()

	store2, err := OpenJobStore(dbPath)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	defer store2.Close()
	q2, err := NewJobQueueWithStore(store2, fb)
	if err != nil {
		t.Fatalf("reopen queue: %v", err)
	}
	if len(q2.Queue) != 0 {
		t.Fatalf("expected 0 jobs after remove+restart, got %d", len(q2.Queue))
	}
}

func TestRemoveFinishedJobs(t *testing.T) {
	fb, tlPath := setupTestMedia(t)
	dbPath := filepath.Join(t.TempDir(), "queue.db")

	store, err := OpenJobStore(dbPath)
	if err != nil {
		t.Fatalf("OpenJobStore: %v", err)
	}
	q, err := NewJobQueueWithStore(store, fb)
	if err != nil {
		t.Fatalf("NewJobQueueWithStore: %v", err)
	}

	q.convertFn = func(ctx context.Context, cfg Config, tl filebrowse.ITimelapse, progress chan<- int) error {
		defer close(progress)
		if strings.HasPrefix(cfg.GetFilename(), "fail") {
			return errors.New("intentional failure")
		}
		progress <- 100
		return nil
	}

	stop := startTestLoop(t, q)

	tl, _ := fb.GetTimelapse(tlPath)
	q.AddJob(testConfig(tlPath, "ok1"), tl)
	q.AddJob(testConfig(tlPath, "fail1"), tl)
	q.AddJob(testConfig(tlPath, "ok2"), tl)
	waitForState(t, q, 1, StateDone)
	waitForState(t, q, 2, StateFailed)
	waitForState(t, q, 3, StateDone)

	// Verify timestamps are serialized in /queue JSON.
	qRec := httptest.NewRecorder()
	q.ServeHTTP(qRec, httptest.NewRequest(http.MethodGet, "/queue", nil))
	var qResp struct {
		Queue []struct {
			ID          int
			CreatedAt   time.Time
			StartedAt   *time.Time
			CompletedAt *time.Time
		}
	}
	if err := json.Unmarshal(qRec.Body.Bytes(), &qResp); err != nil {
		t.Fatalf("unmarshal queue timestamps: %v", err)
	}
	for _, j := range qResp.Queue {
		if j.CreatedAt.IsZero() || j.StartedAt == nil || j.CompletedAt == nil {
			t.Fatalf("expected non-zero timestamps for job %d, got %+v", j.ID, j)
		}
	}

	req := httptest.NewRequest(http.MethodPost, "/queue-remove-finished", nil)
	rec := httptest.NewRecorder()
	q.ServeRemoveFinished(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("ServeRemoveFinished status=%d body=%s", rec.Code, rec.Body.String())
	}

	stop()
	store.Close()

	store2, err := OpenJobStore(dbPath)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	defer store2.Close()
	q2, err := NewJobQueueWithStore(store2, fb)
	if err != nil {
		t.Fatalf("reopen queue: %v", err)
	}
	if len(q2.Queue) != 1 || q2.Queue[0].ID != 2 || q2.Queue[0].State != StateFailed {
		t.Fatalf("expected only failed job 2 to remain, got %+v", q2.Queue)
	}
}
