package engine

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"timelapse-queue/filebrowse"

	log "github.com/sirupsen/logrus"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// JobRecord is the persistent SQLite/GORM representation of a queued Job.
type JobRecord struct {
	ID            uint   `gorm:"primaryKey;autoIncrement"`
	State         string `gorm:"not null;index"`
	LogPath       string
	Progress      int
	ImagePath     string
	TimelapseName string
	ConfigJSON    string `gorm:"type:text;not null"`
	StartTime     *time.Time
	StopTime      *time.Time
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

// JobStore persists JobQueue state to a SQLite database via GORM.
type JobStore struct {
	db *gorm.DB
}

// OpenJobStore opens (and migrates) a SQLite-backed JobStore at dbPath.
// Passing "" or ":memory:" opens an in-memory SQLite database.
func OpenJobStore(dbPath string) (*JobStore, error) {
	dsn := ":memory:"
	if dbPath != "" && dbPath != ":memory:" {
		if err := os.MkdirAll(filepath.Dir(dbPath), 0755); err != nil {
			return nil, fmt.Errorf("create state directory: %w", err)
		}
		dsn = dbPath + "?_journal_mode=WAL&_busy_timeout=5000"
	}

	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Warn),
	})
	if err != nil {
		return nil, fmt.Errorf("open sqlite database %q: %w", dbPath, err)
	}

	sqlDB, err := db.DB()
	if err != nil {
		return nil, fmt.Errorf("access underlying sql.DB: %w", err)
	}
	// SQLite supports a single writer at a time; cap connections to 1 to avoid
	// lock contention and keep in-memory DBs bound to one connection.
	sqlDB.SetMaxOpenConns(1)

	if err := db.AutoMigrate(&JobRecord{}); err != nil {
		sqlDB.Close()
		return nil, fmt.Errorf("migrate job_records schema: %w", err)
	}

	return &JobStore{db: db}, nil
}

// Close closes the underlying SQLite connection.
func (s *JobStore) Close() error {
	if s == nil || s.db == nil {
		return nil
	}
	sqlDB, err := s.db.DB()
	if err != nil {
		return err
	}
	return sqlDB.Close()
}

func jobToRecord(j *Job) (*JobRecord, error) {
	cfgBytes, err := json.Marshal(j.Config)
	if err != nil {
		return nil, fmt.Errorf("marshal job config: %w", err)
	}
	rec := &JobRecord{
		ID:            uint(j.ID),
		State:         string(j.State),
		LogPath:       j.LogPath,
		Progress:      j.Progress,
		ImagePath:     j.ImagePath,
		TimelapseName: j.TimelapseName,
		ConfigJSON:    string(cfgBytes),
	}
	if !j.CreatedAt.IsZero() {
		rec.CreatedAt = j.CreatedAt
	}
	if !j.start.IsZero() {
		t := j.start
		rec.StartTime = &t
	}
	if !j.stop.IsZero() {
		t := j.stop
		rec.StopTime = &t
	}
	return rec, nil
}

// Create inserts a new job into SQLite and populates j.ID from the autoincrement primary key.
func (s *JobStore) Create(j *Job) error {
	rec, err := jobToRecord(j)
	if err != nil {
		return err
	}
	rec.ID = 0 // Let SQLite assign the next autoincrement ID.
	if err := s.db.Create(rec).Error; err != nil {
		return err
	}
	j.ID = int(rec.ID)
	j.CreatedAt = rec.CreatedAt
	return nil
}

// Save updates an existing job's mutable fields in SQLite.
func (s *JobStore) Save(j *Job) error {
	var startPtr, stopPtr *time.Time
	if !j.start.IsZero() {
		t := j.start
		startPtr = &t
	}
	if !j.stop.IsZero() {
		t := j.stop
		stopPtr = &t
	}
	return s.db.Model(&JobRecord{}).Where("id = ?", j.ID).Updates(map[string]interface{}{
		"state":      string(j.State),
		"log_path":   j.LogPath,
		"progress":   j.Progress,
		"start_time": startPtr,
		"stop_time":  stopPtr,
	}).Error
}

// Delete removes a job record from SQLite.
func (s *JobStore) Delete(id int) error {
	return s.db.Delete(&JobRecord{}, id).Error
}

// DeleteByState removes all job records matching the given state from SQLite.
func (s *JobStore) DeleteByState(state jobState) (int64, error) {
	res := s.db.Where("state = ?", string(state)).Delete(&JobRecord{})
	return res.RowsAffected, res.Error
}

// MarkActiveInterrupted transitions any jobs that were active or cancelling
// when the server stopped/crashed into the "interrupted" state.
func (s *JobStore) MarkActiveInterrupted() (int64, error) {
	now := time.Now()
	res := s.db.Model(&JobRecord{}).
		Where("state IN ?", []string{string(StateActive), string(StateCancel)}).
		Updates(map[string]interface{}{
			"state":     string(StateInterrupted),
			"stop_time": now,
		})
	return res.RowsAffected, res.Error
}

// LoadAll returns all persisted job records ordered by ID ascending.
func (s *JobStore) LoadAll() ([]JobRecord, error) {
	var records []JobRecord
	if err := s.db.Order("id ASC").Find(&records).Error; err != nil {
		return nil, err
	}
	return records, nil
}

func recordToJob(rec JobRecord, browser *filebrowse.FileBrowser) (*Job, error) {
	cfg := &baseConfig{}
	if err := json.Unmarshal([]byte(rec.ConfigJSON), cfg); err != nil {
		return nil, fmt.Errorf("unmarshal config for job %d: %w", rec.ID, err)
	}

	var tl filebrowse.ITimelapse
	if browser != nil && cfg.Path != "" {
		t, err := browser.GetTimelapse(cfg.Path)
		if err != nil {
			// Source media may have been moved/deleted after completion; keep the
			// job visible in the queue so the user can inspect or remove it.
			log.Warnf("Could not resolve timelapse %q for persisted job %d: %v", cfg.Path, rec.ID, err)
		} else {
			tl = t
		}
	}

	j := &Job{
		State:         jobState(rec.State),
		ID:            int(rec.ID),
		LogPath:       rec.LogPath,
		Progress:      rec.Progress,
		Timelapse:     tl,
		ImagePath:     rec.ImagePath,
		TimelapseName: rec.TimelapseName,
		Config:        cfg,
		CreatedAt:     rec.CreatedAt,
	}
	if rec.StartTime != nil {
		j.start = *rec.StartTime
	}
	if rec.StopTime != nil {
		j.stop = *rec.StopTime
	}
	return j, nil
}
