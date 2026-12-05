package engine

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"time"

	"timelapse-queue/filebrowse"

	log "github.com/sirupsen/logrus"
)

type jobState string

const (
	StatePending     = jobState("pending")
	StateActive      = jobState("active")
	StateDone        = jobState("done")
	StateCancel      = jobState("cancel")
	StateFailed      = jobState("failed")
	StateInterrupted = jobState("interrupted")
)

type Job struct {
	State    jobState
	ID       int
	LogPath  string
	Progress int

	Timelapse filebrowse.ITimelapse

	ImagePath     string
	TimelapseName string

	Config Config

	// Elapsed time, derived from start time. Updated as part of JSON serialization.
	ElapsedString string

	// Number of images expected in the job, updated as part of the JSON serialization.
	ExpectedFrames int

	// Client-visible system path for finished video files (populated when OPEN_PATH_PREFIX is set).
	OutputSystemPath string `json:",omitempty"`

	// Timestamps exposed in JSON for queue UI display and sorting.
	CreatedAt   time.Time
	StartedAt   *time.Time `json:",omitempty"`
	CompletedAt *time.Time `json:",omitempty"`

	start time.Time
	stop  time.Time

	// Cancels this job.
	cancelf context.CancelFunc
}

type convertFunc func(ctx context.Context, config Config, timelapse filebrowse.ITimelapse, progress chan<- int) error

type JobQueue struct {
	Queue          []*Job
	OpenPathPrefix string `json:",omitempty"`
	LocalFS        bool   `json:"-"`

	jobIDgen int

	store     *JobStore
	browser   *filebrowse.FileBrowser
	convertFn convertFunc

	current      *Job
	jobdonec     chan error
	jobprogressc chan int

	serialc         chan chan *jsonResp
	addc            chan *Job
	cancelc         chan *jobOp
	removec         chan *jobOp
	deletec         chan *jobOp
	retryc          chan *jobOp
	removeFinishedc chan chan error

	stateMu   sync.Mutex
	stateSubs map[chan struct{}]struct{}
}

func NewJobQueue() *JobQueue {
	return &JobQueue{
		Queue:           []*Job{},
		convertFn:       Convert,
		serialc:         make(chan chan *jsonResp),
		addc:            make(chan *Job),
		cancelc:         make(chan *jobOp),
		removec:         make(chan *jobOp),
		deletec:         make(chan *jobOp),
		retryc:          make(chan *jobOp),
		removeFinishedc: make(chan chan error),
	}
}

// SetOpenPathPrefix configures the client-visible root path prefix (e.g. "Z:\"
// or "/media/timelapses/") used to derive Open links for completed videos.
func (q *JobQueue) SetOpenPathPrefix(prefix string) {
	q.OpenPathPrefix = NormalizeOpenPrefix(prefix)
}

// NewJobQueueWithStore initializes a JobQueue backed by a persistent JobStore.
// Any jobs that were active/cancelling when the server previously stopped are
// marked "interrupted"; previously queued "pending" jobs are loaded and will
// automatically resume once Loop starts.
func NewJobQueueWithStore(store *JobStore, browser *filebrowse.FileBrowser) (*JobQueue, error) {
	q := NewJobQueue()
	q.store = store
	q.browser = browser

	if store == nil {
		return q, nil
	}

	if interrupted, err := store.MarkActiveInterrupted(); err != nil {
		return nil, fmt.Errorf("mark active jobs interrupted: %w", err)
	} else if interrupted > 0 {
		log.Warnf("Marked %d in-progress job(s) as interrupted after restart", interrupted)
	}

	records, err := store.LoadAll()
	if err != nil {
		return nil, fmt.Errorf("load persisted jobs: %w", err)
	}

	for _, rec := range records {
		j, err := recordToJob(rec, browser)
		if err != nil {
			log.Errorf("Skipping corrupted job record %d: %v", rec.ID, err)
			continue
		}
		q.Queue = append(q.Queue, j)
		if j.ID >= q.jobIDgen {
			q.jobIDgen = j.ID + 1
		}
	}
	if len(q.Queue) > 0 {
		log.Infof("Restored %d job(s) from persistent queue store", len(q.Queue))
	}

	return q, nil
}

// SubscribeState returns a channel signaled whenever any job in the queue is
// added, removed, or changes state, along with an unsubscribe cleanup function.
func (q *JobQueue) SubscribeState() (<-chan struct{}, func()) {
	ch := make(chan struct{}, 1)
	q.stateMu.Lock()
	if q.stateSubs == nil {
		q.stateSubs = make(map[chan struct{}]struct{})
	}
	q.stateSubs[ch] = struct{}{}
	q.stateMu.Unlock()
	return ch, func() {
		q.stateMu.Lock()
		delete(q.stateSubs, ch)
		q.stateMu.Unlock()
	}
}

func (q *JobQueue) notifyStateChange() {
	q.stateMu.Lock()
	for ch := range q.stateSubs {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
	q.stateMu.Unlock()
}

type jobOp struct {
	ID   int
	Errc chan error
}

func (q *JobQueue) persistJob(j *Job) {
	if q.store == nil || j == nil {
		return
	}
	if err := q.store.Save(j); err != nil {
		log.Errorf("Failed to persist job %d state %q: %v", j.ID, j.State, err)
	}
}

func (q *JobQueue) nextJob() *Job {
	for _, j := range q.Queue {
		if j.State == StatePending {
			return j
		}
	}
	return nil
}

func (q *JobQueue) getJob(ID int) *Job {
	for _, j := range q.Queue {
		if j.ID == ID {
			return j
		}
	}
	return nil
}

func isPathWithinRoot(root, target string) bool {
	if root == "" || target == "" {
		return false
	}
	cleanRoot := filepath.Clean(root)
	cleanTarget := filepath.Clean(target)
	if rRoot, err := filepath.EvalSymlinks(cleanRoot); err == nil {
		cleanRoot = rRoot
	}
	if rTarget, err := filepath.EvalSymlinks(filepath.Dir(cleanTarget)); err == nil {
		cleanTarget = filepath.Join(rTarget, filepath.Base(cleanTarget))
	}
	rel, err := filepath.Rel(cleanRoot, cleanTarget)
	if err != nil {
		return false
	}
	if rel == "" || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return false
	}
	return true
}

func jobOutputDirRel(j *Job) string {
	if j == nil {
		return ""
	}
	if j.Config != nil {
		if custom := strings.TrimSpace(j.Config.GetOutputDir()); custom != "" {
			norm := strings.Trim(filepath.ToSlash(custom), "/")
			if norm == "." {
				return ""
			}
			return norm
		}
	}
	if j.Timelapse != nil {
		return j.Timelapse.View().OutputPath
	}
	if j.ImagePath != "" {
		d := path.Dir(filepath.ToSlash(j.ImagePath))
		if d == "." || d == "/" {
			return ""
		}
		return d
	}
	return ""
}

func (q *JobQueue) resolveJobOutputPath(j *Job, base string) (string, error) {
	if j == nil {
		return "", fmt.Errorf("missing job")
	}
	outDir := ""
	if j.Config != nil {
		outDir = strings.TrimSpace(j.Config.GetOutputDir())
	}
	if outDir != "" {
		if q.browser != nil {
			return q.browser.ResolveDirOutputPath(outDir, base)
		}
		if j.Timelapse != nil {
			return j.Timelapse.GetOutputFullPathInDir(outDir, base)
		}
		return "", fmt.Errorf("unable to resolve custom output directory %q for job %v", outDir, j.ID)
	}
	if j.Timelapse != nil {
		return j.Timelapse.GetOutputFullPath(base), nil
	}
	if q.browser != nil && j.ImagePath != "" {
		return q.browser.ResolveOutputPath(j.ImagePath, base), nil
	}
	return "", fmt.Errorf("unable to resolve output path for job %v", j.ID)
}

func (q *JobQueue) deleteJobFiles(ID int) error {
	for i, j := range q.Queue {
		if j.ID != ID {
			continue
		}
		if j.Config.GetConvertOptions().RenameOnly {
			return fmt.Errorf("cannot delete output files for rename-only job %v", ID)
		}
		if j.State != StateDone && j.State != StateFailed && j.State != StateInterrupted {
			return fmt.Errorf("could not delete job %v in state %v", ID, j.State)
		}

		mp4Name := j.Config.GetFilename()
		logName := j.Config.GetDebugFilename()
		mp4Path, err := q.resolveJobOutputPath(j, mp4Name)
		if err != nil {
			return err
		}
		logPath, err := q.resolveJobOutputPath(j, logName)
		if err != nil {
			return err
		}

		if !strings.HasSuffix(strings.ToLower(mp4Path), ".mp4") || !strings.HasSuffix(strings.ToLower(logPath), ".mp4.log") {
			return fmt.Errorf("refusing to delete unexpected output paths for job %v", ID)
		}
		if j.Timelapse != nil {
			for _, src := range j.Timelapse.SourcePaths() {
				if sameLocalPath(mp4Path, src) {
					return fmt.Errorf("refusing to delete source input video for job %v", ID)
				}
			}
		} else if q.browser != nil {
			if cfg, ok := j.Config.(*baseConfig); ok && cfg.Path != "" {
				for _, part := range strings.Split(cfg.Path, ",") {
					if fullSrc, err := q.browser.GetFullPath(part); err == nil && sameLocalPath(mp4Path, fullSrc) {
						return fmt.Errorf("refusing to delete source input video for job %v", ID)
					}
				}
			}
		}
		if q.browser != nil {
			if q.browser.MultiDrive {
				if !filepath.IsAbs(mp4Path) || !filepath.IsAbs(logPath) {
					return fmt.Errorf("refusing to delete non-absolute paths for job %v", ID)
				}
			} else if q.browser.Root != "" {
				if !isPathWithinRoot(q.browser.Root, mp4Path) || !isPathWithinRoot(q.browser.Root, logPath) {
					return fmt.Errorf("refusing to delete files outside media root for job %v", ID)
				}
			}
		}

		if err := os.Remove(mp4Path); err != nil && !os.IsNotExist(err) {
			return fmt.Errorf("delete output video %q: %w", mp4Path, err)
		}
		if err := os.Remove(logPath); err != nil && !os.IsNotExist(err) {
			return fmt.Errorf("delete log file %q: %w", logPath, err)
		}
		log.Infof("deleted output files for job %d: %s, %s", ID, mp4Path, logPath)

		if q.store != nil {
			if err := q.store.Delete(ID); err != nil {
				return fmt.Errorf("delete job %v from store: %w", ID, err)
			}
		}
		q.Queue = append(q.Queue[0:i], q.Queue[i+1:]...)
		q.notifyStateChange()
		return nil
	}
	return fmt.Errorf("job %v not found in queue", ID)
}

func (q *JobQueue) removeJob(ID int) error {
	for i, j := range q.Queue {
		if j.ID == ID {
			if j.State == StateActive || j.State == StateCancel {
				return fmt.Errorf("could not remove job %v in state %v", ID, j.State)
			}
			if q.store != nil {
				if err := q.store.Delete(ID); err != nil {
					return fmt.Errorf("delete job %v from store: %w", ID, err)
				}
			}
			q.Queue = append(q.Queue[0:i], q.Queue[i+1:]...)
			q.notifyStateChange()
			return nil
		}
	}
	return fmt.Errorf("job %v not found in queue", ID)
}

func (q *JobQueue) removeFinishedJobs() error {
	if q.store != nil {
		if _, err := q.store.DeleteByState(StateDone); err != nil {
			return fmt.Errorf("delete finished jobs from store: %w", err)
		}
	}
	remaining := q.Queue[:0]
	for _, j := range q.Queue {
		if j.State != StateDone {
			remaining = append(remaining, j)
		}
	}
	q.Queue = remaining
	q.notifyStateChange()
	return nil
}

func (q *JobQueue) cancelJob(ID int) error {
	j := q.getJob(ID)
	if j == nil {
		return fmt.Errorf("job %v not found", ID)
	}

	if j.State != StateActive {
		return fmt.Errorf("job not in active state and cannot be canceled")
	}
	if j.cancelf == nil {
		return fmt.Errorf("job not running or already canceled")
	}

	j.cancelf()
	j.cancelf = nil
	j.State = StateCancel
	q.persistJob(j)
	q.notifyStateChange()
	return nil
}

func (q *JobQueue) resolveTimelapse(j *Job) error {
	if q.browser == nil {
		if j.Timelapse == nil {
			return fmt.Errorf("timelapse unavailable for job %d", j.ID)
		}
		return nil
	}
	cfg, ok := j.Config.(*baseConfig)
	if !ok || cfg.Path == "" {
		if j.Timelapse != nil {
			return nil
		}
		return fmt.Errorf("missing timelapse path for job %d", j.ID)
	}
	t, err := q.browser.GetTimelapse(cfg.Path)
	if err != nil {
		return err
	}
	j.Timelapse = t
	return nil
}

func (q *JobQueue) retryJob(ctx context.Context, ID int) error {
	j := q.getJob(ID)
	if j == nil {
		return fmt.Errorf("job %v not found", ID)
	}
	if j.State != StateInterrupted && j.State != StateFailed {
		return fmt.Errorf("job %v in state %v cannot be retried", ID, j.State)
	}

	if err := q.resolveTimelapse(j); err != nil {
		return fmt.Errorf("cannot retry job %v: %w", ID, err)
	}

	// Remove any leftover partial output video from the failed/interrupted run
	// so FFmpeg does not abort on an existing file.
	if !j.Config.GetConvertOptions().RenameOnly {
		if outPath, err := q.resolveJobOutputPath(j, j.Config.GetFilename()); err == nil && outPath != "" {
			if err := os.Remove(outPath); err != nil && !os.IsNotExist(err) {
				return fmt.Errorf("remove partial output %q: %w", outPath, err)
			}
		}
	}

	j.State = StatePending
	j.LogPath = ""
	j.Progress = 0
	j.start = time.Time{}
	j.stop = time.Time{}
	j.ElapsedString = ""
	q.persistJob(j)
	q.notifyStateChange()

	q.maybeStartNext(ctx)
	return nil
}

func (q *JobQueue) maybeStartNext(ctx context.Context) {
	if ctx.Err() != nil {
		return
	}
	for q.current == nil {
		if ctx.Err() != nil {
			return
		}
		j := q.nextJob()
		if j == nil {
			return // No jobs remaining.
		}

		if j.Timelapse == nil {
			if err := q.resolveTimelapse(j); err != nil {
				log.Errorf("Failed to resolve timelapse for queued job %d: %v", j.ID, err)
				j.State = StateFailed
				j.stop = time.Now()
				q.persistJob(j)
				q.notifyStateChange()
				continue
			}
		}

		// Start next job.
		j.State = StateActive
		j.LogPath = j.Config.GetDebugFilename()
		j.Progress = 0
		j.start = time.Now()
		j.stop = time.Time{}
		q.persistJob(j)

		jobCtx, cancel := context.WithCancel(ctx)
		q.jobdonec = make(chan error, 1)
		q.jobprogressc = make(chan int)
		j.cancelf = cancel
		go func(job *Job, progressc chan int, donec chan error) {
			defer close(donec)
			donec <- q.convertFn(jobCtx, job.Config, job.Timelapse, progressc)
		}(j, q.jobprogressc, q.jobdonec)
		q.current = j
		q.notifyStateChange()
		log.Infof("job %d started", j.ID)
	}
}

func (q *JobQueue) markJobDone(err error) {
	j := q.current
	j.stop = time.Now()
	if err != nil {
		j.State = StateFailed
	} else {
		j.State = StateDone
		j.Progress = 100
	}
	q.persistJob(j)

	q.jobdonec = nil
	q.jobprogressc = nil
	q.current = nil
	q.notifyStateChange()

	log.Infof("job %d completed (%s)", j.ID, j.State)

	// Ensure we run a GC cycle and release idle heap pages back to the OS
	// before running the next job.
	runtime.GC()
	debug.FreeOSMemory()
	log.Infof("gc complete")
}

func (q *JobQueue) AddJob(config Config, t filebrowse.ITimelapse) {
	j := &Job{
		State:         StatePending,
		Timelapse:     t,
		ImagePath:     t.ImagePath(),
		TimelapseName: t.TimelapseName(),
		Config:        config,
		CreatedAt:     time.Now(),
	}
	q.addc <- j
}

func (q *JobQueue) toJSON() *jsonResp {
	now := time.Now()
	for _, j := range q.Queue {
		if j.start.IsZero() {
			j.ElapsedString = ""
			j.StartedAt = nil
		} else {
			startCopy := j.start
			j.StartedAt = &startCopy
			end := now
			if !j.stop.IsZero() {
				end = j.stop
			}
			j.ElapsedString = end.Sub(j.start).Truncate(time.Second).String()
		}
		if j.stop.IsZero() {
			j.CompletedAt = nil
		} else {
			stopCopy := j.stop
			j.CompletedAt = &stopCopy
		}
		j.ExpectedFrames = j.Config.GetExpectedFrames(j.Timelapse)
		j.OutputSystemPath = ""
		if j.State == StateDone && !j.Config.GetConvertOptions().RenameOnly {
			if q.LocalFS && q.browser != nil {
				if p, err := q.resolveJobOutputPath(j, j.Config.GetFilename()); err == nil {
					j.OutputSystemPath = p
				}
			} else if q.OpenPathPrefix != "" {
				j.OutputSystemPath = FormatSystemPath(q.OpenPathPrefix, jobOutputDirRel(j), j.Config.GetFilename())
			}
		}
	}

	r, err := json.Marshal(q)
	return &jsonResp{
		Result: r,
		Err:    err,
	}
}

func (q *JobQueue) Loop(ctx context.Context) {
	exitc := ctx.Done()
	log.Info("starting job queue")

	// Resume any previously queued pending jobs loaded from persistent storage.
	q.maybeStartNext(ctx)

	for {
		select {
		case j := <-q.addc:
			if q.store != nil {
				if err := q.store.Create(j); err != nil {
					log.Errorf("Failed to persist new job: %v", err)
					j.ID = q.jobIDgen
					q.jobIDgen++
				} else if j.ID >= q.jobIDgen {
					q.jobIDgen = j.ID + 1
				}
			} else {
				j.ID = q.jobIDgen
				q.jobIDgen++
			}
			q.Queue = append(q.Queue, j)
			log.Infof("new job %d added to queue", j.ID)
			q.notifyStateChange()
			q.maybeStartNext(ctx)
		case t := <-q.cancelc:
			log.Infof("issue cancel of job %d", t.ID)
			err := q.cancelJob(t.ID)
			t.Errc <- err
		case t := <-q.removec:
			log.Infof("remove job %d", t.ID)
			err := q.removeJob(t.ID)
			t.Errc <- err
		case t := <-q.deletec:
			log.Infof("delete output files and remove job %d", t.ID)
			err := q.deleteJobFiles(t.ID)
			t.Errc <- err
		case t := <-q.retryc:
			log.Infof("retry job %d", t.ID)
			err := q.retryJob(ctx, t.ID)
			t.Errc <- err
		case errc := <-q.removeFinishedc:
			log.Info("remove all finished jobs")
			errc <- q.removeFinishedJobs()
		case err := <-q.jobdonec:
			q.markJobDone(err)
			q.maybeStartNext(ctx)
		case p, ok := <-q.jobprogressc:
			if !ok {
				q.jobprogressc = nil
				continue
			}
			if q.current != nil && p != q.current.Progress {
				q.current.Progress = p
				q.persistJob(q.current)
			}
		case c := <-q.serialc:
			c <- q.toJSON()
		case <-exitc:
			log.Info("job queue stopping")
			if q.current != nil {
				if q.current.cancelf != nil {
					q.current.cancelf()
					q.current.cancelf = nil
				}
				deadline := time.NewTimer(4 * time.Second)
				defer deadline.Stop()
			waitLoop:
				for q.jobdonec != nil {
					select {
					case _, ok := <-q.jobprogressc:
						if !ok {
							q.jobprogressc = nil
						}
					case <-q.jobdonec:
						q.jobdonec = nil
						break waitLoop
					case <-deadline.C:
						log.Warn("Timed out waiting for active job to stop during shutdown")
						break waitLoop
					}
				}
				q.current.State = StateInterrupted
				q.current.stop = time.Now()
				q.persistJob(q.current)
				q.current = nil
				q.notifyStateChange()
			}
			return
		}
	}
}

type jsonResp struct {
	Result []byte
	Err    error
}

func (q *JobQueue) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	c := make(chan *jsonResp)
	q.serialc <- c
	resp := <-c
	if resp.Err != nil {
		http.Error(w, resp.Err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write(resp.Result)
}

func (q *JobQueue) handlePostJobOp(w http.ResponseWriter, r *http.Request, opc chan *jobOp) {
	if r.Method != "POST" {
		http.Error(w, "Requires POST", http.StatusBadRequest)
		return
	}
	if err := r.ParseForm(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	ID, err := strconv.Atoi(r.Form.Get("id"))
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	t := &jobOp{
		ID:   ID,
		Errc: make(chan error),
	}
	opc <- t
	err = <-t.Errc
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
}

func (q *JobQueue) ServeCancel(w http.ResponseWriter, r *http.Request) {
	q.handlePostJobOp(w, r, q.cancelc)
}

func (q *JobQueue) ServeRemove(w http.ResponseWriter, r *http.Request) {
	q.handlePostJobOp(w, r, q.removec)
}

func (q *JobQueue) ServeDelete(w http.ResponseWriter, r *http.Request) {
	q.handlePostJobOp(w, r, q.deletec)
}

func (q *JobQueue) ServeRetry(w http.ResponseWriter, r *http.Request) {
	q.handlePostJobOp(w, r, q.retryc)
}

func (q *JobQueue) ServeRemoveFinished(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.Error(w, "Requires POST", http.StatusBadRequest)
		return
	}
	errc := make(chan error)
	q.removeFinishedc <- errc
	if err := <-errc; err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
}
