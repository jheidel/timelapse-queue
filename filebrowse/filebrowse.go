package filebrowse

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	cache "github.com/patrickmn/go-cache"
	log "github.com/sirupsen/logrus"
)

const (
	// FilesystemCacheDuration controls the maximum allowed staleness of filesystem entries.
	FilesystemCacheDuration = 15 * time.Second

	// maxChildScanWorkers bounds concurrent 1-level child directory scans.
	maxChildScanWorkers = 8

	// maxVideoProbeWorkers bounds concurrent FFmpeg metadata probes during Browse.
	maxVideoProbeWorkers = 4

	// defaultBrowseProbeBudget caps total time spent probing uncached videos in a
	// single /filebrowser request so folders with dozens of videos still open quickly.
	defaultBrowseProbeBudget = 5 * time.Second

	// defaultChildProbeBudget caps per-subfolder video probing during 1-level
	// parent directory peeking. Generous enough for cold FFmpeg startup while
	// still bounding slow NAS/HDD directories.
	defaultChildProbeBudget = 3 * time.Second
)

var (
	timelapseRE = regexp.MustCompile(`^([^\d]*)(\d+)\.(\w+)$`)

	// Hide the following files & folders from results
	excludeRE = regexp.MustCompile(`^\..*`)

	allowedEXT = []string{"jpg", "jpeg"}
)

type FileBrowser struct {
	// Root is the base of the file system to serve up.
	// Unused when MultiDrive is true (Windows local-filesystem mode).
	Root string

	// LocalFS indicates the browser is exposing the user's local desktop
	// filesystem directly rather than a mounted server root.
	LocalFS bool

	// MultiDrive enables a virtual top-level drive listing (e.g. C:\, D:\)
	// for Windows local-filesystem browsing.
	MultiDrive bool

	// OpenPathPrefix is an optional client-visible display prefix for Root
	// (e.g. "Z:\" or "/media/timelapses/").
	OpenPathPrefix string

	// BrowseProbeBudget and ChildProbeBudget optionally override the default
	// video probing time budgets when set to positive durations.
	BrowseProbeBudget time.Duration
	ChildProbeBudget  time.Duration

	// listCache is the cache used for (possibly expensive) file list operations
	listCache *cache.Cache

	// videoProbeCache caches FFmpeg metadata probes keyed by (path, size, mtime).
	videoProbeCache *cache.Cache

	// videoThumbCache caches generated JPEG thumbnails for video files.
	videoThumbCache *byteLRUCache
}

func NewFileBrowser(root string) *FileBrowser {
	c := cache.New(FilesystemCacheDuration, 5*time.Minute)
	return &FileBrowser{
		Root:            root,
		listCache:       c,
		videoProbeCache: cache.New(videoProbeCacheTTL, 10*time.Minute),
		videoThumbCache: newByteLRUCache(videoThumbCacheMaxBytes),
	}
}

type Directory struct {
	Name           string          `json:"Name"`
	Path           string          `json:"Path"`
	ModTime        string          `json:"ModTime,omitempty"`
	TimelapseCount int             `json:"TimelapseCount,omitempty"`
	VideoCount     int             `json:"VideoCount,omitempty"`
	SubdirCount    int             `json:"SubdirCount,omitempty"`
	Timelapse      *Timelapse      `json:"Timelapse,omitempty"`
	Video          *VideoTimelapse `json:"Video,omitempty"`
}
type Response struct {
	OpenPathPrefix string `json:"OpenPathPrefix,omitempty"`
	LocalFS        bool   `json:"LocalFS,omitempty"`
	MultiDrive     bool   `json:"MultiDrive,omitempty"`
	Parents        []*Directory
	Dirs           []*Directory
	Timelapses     []*Timelapse
	Videos         []*VideoTimelapse `json:"Videos,omitempty"`
	ExistingFiles  []string          `json:"ExistingFiles,omitempty"`
}

func isWithinRoot(root, candidate string) bool {
	if candidate == root {
		return true
	}
	sep := string(os.PathSeparator)
	if strings.HasSuffix(root, sep) {
		return strings.HasPrefix(candidate, root)
	}
	return strings.HasPrefix(candidate, root+sep)
}

// parseDriveAPIPath parses a Windows multi-drive API path such as "C:",
// "C:/", or "C:/Users/jeff/01" into an uppercase drive letter and safe
// relative path segments. Rejects ".." traversal segments.
func parseDriveAPIPath(p string) (string, []string, bool) {
	norm := strings.ReplaceAll(strings.TrimSpace(p), `\`, "/")
	if len(norm) < 2 || norm[1] != ':' {
		return "", nil, false
	}
	c := norm[0]
	if !((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')) {
		return "", nil, false
	}
	drive := strings.ToUpper(string(c))
	rest := norm[2:]
	if rest != "" && !strings.HasPrefix(rest, "/") {
		return "", nil, false
	}
	rest = strings.Trim(rest, "/")
	if rest == "" {
		return drive, nil, true
	}
	rawParts := strings.Split(rest, "/")
	parts := make([]string, 0, len(rawParts))
	for _, seg := range rawParts {
		if seg == "" || seg == "." {
			continue
		}
		if seg == ".." {
			return "", nil, false
		}
		parts = append(parts, seg)
	}
	return drive, parts, true
}

func formatDriveAPIPath(drive string, parts []string) string {
	if len(parts) == 0 {
		return drive + ":"
	}
	return drive + ":/" + strings.Join(parts, "/")
}

func buildDriveOSPath(drive string, parts []string) string {
	base := drive + ":" + string(os.PathSeparator)
	if len(parts) == 0 {
		return base
	}
	elems := append([]string{base}, parts...)
	return filepath.Join(elems...)
}

// ResolveOutputPath returns the full local OS path for an output file placed
// alongside the given API-relative timelapse path.
func (f *FileBrowser) ResolveOutputPath(timelapseRelPath, base string) string {
	clean := filepath.ToSlash(strings.TrimSpace(timelapseRelPath))
	dir, _ := path.Split(clean)
	dir = strings.TrimRight(dir, "/")
	if f.MultiDrive {
		if drive, parts, ok := parseDriveAPIPath(dir); ok {
			osDir := buildDriveOSPath(drive, parts)
			if base == "" {
				return osDir
			}
			return filepath.Join(osDir, base)
		}
	}
	return filepath.Join(f.Root, filepath.FromSlash(dir), base)
}

// ResolveDirPath validates an API-relative directory path and returns its
// resolved on-disk path, ensuring it exists, is a directory, and stays within Root.
func (f *FileBrowser) ResolveDirPath(dirAPIPath string) (string, error) {
	trimmed := strings.TrimSpace(dirAPIPath)
	if f.MultiDrive {
		if trimmed == "" || trimmed == "." || trimmed == "/" {
			return "", errors.New("please choose a drive or folder")
		}
		drive, parts, ok := parseDriveAPIPath(trimmed)
		if !ok {
			return "", fmt.Errorf("invalid folder path %q", dirAPIPath)
		}
		b := buildDriveOSPath(drive, parts)
		if resolved, err := filepath.EvalSymlinks(b); err == nil {
			b = resolved
		}
		info, err := os.Stat(b)
		if err != nil {
			return "", fmt.Errorf("output folder not found: %w", err)
		}
		if !info.IsDir() {
			return "", fmt.Errorf("%q is not a directory", dirAPIPath)
		}
		return b, nil
	}

	norm := filepath.ToSlash(trimmed)
	for _, seg := range strings.Split(norm, "/") {
		if seg == ".." {
			return "", errors.New("permission denied, invalid folder path")
		}
	}
	if norm == "." || norm == "/" {
		norm = ""
	}
	root, err := filepath.EvalSymlinks(f.Root)
	if err != nil {
		return "", err
	}
	target := filepath.Join(root, filepath.FromSlash(norm))
	resolved, err := filepath.EvalSymlinks(target)
	if err != nil {
		return "", fmt.Errorf("output folder not found: %w", err)
	}
	if !isWithinRoot(root, resolved) {
		return "", errors.New("permission denied, not in root")
	}
	info, err := os.Stat(resolved)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", fmt.Errorf("%q is not a directory", dirAPIPath)
	}
	return resolved, nil
}

// ResolveDirOutputPath resolves a plain filename base inside the validated
// API-relative directory dirAPIPath.
func (f *FileBrowser) ResolveDirOutputPath(dirAPIPath, base string) (string, error) {
	absDir, err := f.ResolveDirPath(dirAPIPath)
	if err != nil {
		return "", err
	}
	if base == "" {
		return absDir, nil
	}
	if base == "." || base == ".." || strings.ContainsAny(base, `/\`) || filepath.Base(base) != base {
		return "", fmt.Errorf("invalid output filename %q", base)
	}
	return filepath.Join(absDir, base), nil
}

// ValidateFolderName checks whether name is a safe single-level directory name.
func ValidateFolderName(name string) (string, error) {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return "", errors.New("folder name is required")
	}
	if len(trimmed) > 128 {
		return "", errors.New("folder name is too long")
	}
	if trimmed == "." || trimmed == ".." || strings.HasPrefix(trimmed, ".") {
		return "", errors.New("folder name cannot start with a dot")
	}
	if strings.HasSuffix(trimmed, ".") || strings.ContainsAny(trimmed, `/\<>:"|?*`) {
		return "", errors.New("folder name contains unsupported characters")
	}
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f {
			return "", errors.New("folder name contains control characters")
		}
	}
	upper := strings.ToUpper(strings.SplitN(trimmed, ".", 2)[0])
	switch upper {
	case "CON", "PRN", "AUX", "NUL",
		"COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
		"LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9":
		return "", fmt.Errorf("folder name %q is reserved", trimmed)
	}
	return trimmed, nil
}

// CreateDir creates a single new child folder inside parentAPIPath and returns
// its API-relative path.
func (f *FileBrowser) CreateDir(parentAPIPath, name string) (string, error) {
	cleanName, err := ValidateFolderName(name)
	if err != nil {
		return "", err
	}
	parentAbs, err := f.ResolveDirPath(parentAPIPath)
	if err != nil {
		return "", err
	}
	newAbs := filepath.Join(parentAbs, cleanName)
	if filepath.Dir(newAbs) != parentAbs {
		return "", errors.New("invalid folder name")
	}
	if _, err := os.Stat(newAbs); err == nil {
		return "", fmt.Errorf("folder %q already exists: %w", cleanName, os.ErrExist)
	}
	if err := os.Mkdir(newAbs, 0755); err != nil {
		return "", fmt.Errorf("create folder %q: %w", cleanName, err)
	}

	if f.listCache != nil {
		f.listCache.Delete(parentAbs)
		f.listCache.Delete(filepath.Dir(parentAbs))
	}

	if f.MultiDrive {
		drive, parts, ok := parseDriveAPIPath(parentAPIPath)
		if !ok {
			return "", fmt.Errorf("invalid parent folder %q", parentAPIPath)
		}
		return formatDriveAPIPath(drive, append(append([]string(nil), parts...), cleanName)), nil
	}
	root, err := filepath.EvalSymlinks(f.Root)
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(root, newAbs)
	if err != nil {
		return "", err
	}
	return filepath.ToSlash(rel), nil
}

func (f *FileBrowser) GetFullPath(p string) (string, error) {
	if f.MultiDrive {
		drive, parts, ok := parseDriveAPIPath(p)
		if !ok {
			return "", fmt.Errorf("invalid drive path %q", p)
		}
		full := buildDriveOSPath(drive, parts)
		return filepath.EvalSymlinks(full)
	}
	root, err := filepath.EvalSymlinks(f.Root)
	if err != nil {
		return "", err
	}
	b, err := filepath.EvalSymlinks(filepath.Join(root, filepath.FromSlash(p)))
	if err != nil {
		return "", err
	}
	if !isWithinRoot(root, b) {
		return "", errors.New("permission denied, not in root")
	}
	return b, nil
}

func (f *FileBrowser) getSingleTimelapse(p string) (ITimelapse, error) {
	clean := filepath.ToSlash(p)
	dir, name := path.Split(clean)

	contents, err := f.scanDir(dir)
	if err != nil {
		return nil, err
	}

	for _, t := range contents.Timelapses {
		if t.Name == name {
			return t, nil
		}
	}
	for _, v := range contents.Videos {
		if v.Name == name {
			if err := v.ensureProbed(context.Background()); err != nil {
				return nil, fmt.Errorf("failed to inspect video %v: %w", name, err)
			}
			return v, nil
		}
	}
	return nil, fmt.Errorf("timelapse %v not found in %v", name, dir)
}

func (f *FileBrowser) getMultiTimelapse(p string) (*MultipartTimelapse, error) {
	t := &MultipartTimelapse{}
	for _, part := range strings.Split(p, ",") {
		pt, err := f.getSingleTimelapse(part)
		if err != nil {
			return nil, err
		}
		t.Parts = append(t.Parts, pt)
	}
	return t, nil
}

func (f *FileBrowser) GetTimelapse(p string) (ITimelapse, error) {
	if strings.Contains(p, ",") {
		return f.getMultiTimelapse(p)
	}
	return f.getSingleTimelapse(p)
}

type tkey struct {
	prefix string
	num    int
}

func (a tkey) less(b tkey) bool {
	if a.prefix != b.prefix {
		return a.prefix < b.prefix
	}
	return a.num < b.num
}

// scanDir reads a single directory without inspecting child subdirectories.
func (f *FileBrowser) scanDir(p string) (*Response, error) {
	if f.MultiDrive {
		return f.scanMultiDriveDir(p)
	}

	root, err := filepath.EvalSymlinks(f.Root)
	if err != nil {
		return nil, err
	}
	b, err := filepath.EvalSymlinks(filepath.Join(root, filepath.FromSlash(p)))
	if err != nil {
		return nil, err
	}
	if !isWithinRoot(root, b) {
		return nil, errors.New("permission denied, not in root")
	}

	entries, err := f.readDirCached(b)
	if err != nil {
		return nil, err
	}

	r := &Response{
		OpenPathPrefix: f.OpenPathPrefix,
		LocalFS:        f.LocalFS,
	}

	relFor := func(name string) (string, error) {
		rel, err := filepath.Rel(root, filepath.Join(b, name))
		if err != nil {
			return "", err
		}
		return filepath.ToSlash(rel), nil
	}
	if err := f.populateEntries(r, b, entries, filepath.ToSlash(p), relFor); err != nil {
		return nil, err
	}

	// Generates list of parents
	rel, err := filepath.Rel(root, b)
	if err != nil {
		return nil, err
	}
	relSlash := filepath.ToSlash(rel)
	pl := strings.Split(relSlash, "/")
	r.Parents = append(r.Parents, &Directory{
		Name: "[top]",
		Path: ".",
	})
	for i := range pl {
		if pl[i] == "" || pl[i] == "." {
			continue
		}
		r.Parents = append(r.Parents, &Directory{
			Name: pl[i],
			Path: path.Join(pl[:i+1]...),
		})
	}

	return r, nil
}

func (f *FileBrowser) scanMultiDriveDir(p string) (*Response, error) {
	trimmed := strings.TrimSpace(p)
	r := &Response{
		OpenPathPrefix: f.OpenPathPrefix,
		LocalFS:        f.LocalFS,
		MultiDrive:     true,
		Parents: []*Directory{
			{Name: "[top]", Path: "."},
		},
	}

	// Virtual root: enumerate accessible Windows drive letters.
	if trimmed == "" || trimmed == "." || trimmed == "/" {
		for _, drv := range listLogicalDrives() {
			letter := strings.ToUpper(drv[:1])
			r.Dirs = append(r.Dirs, &Directory{
				Name: drv,
				Path: letter + ":",
			})
		}
		return r, nil
	}

	drive, parts, ok := parseDriveAPIPath(trimmed)
	if !ok {
		return nil, fmt.Errorf("invalid drive path %q", p)
	}
	b := buildDriveOSPath(drive, parts)
	if resolved, err := filepath.EvalSymlinks(b); err == nil {
		b = resolved
	}

	entries, err := f.readDirCached(b)
	if err != nil {
		return nil, err
	}

	parentAPI := formatDriveAPIPath(drive, parts)
	parentWithSlash := parentAPI + "/"
	relFor := func(name string) (string, error) {
		return formatDriveAPIPath(drive, append(append([]string(nil), parts...), name)), nil
	}
	if err := f.populateEntries(r, b, entries, parentWithSlash, relFor); err != nil {
		return nil, err
	}

	r.Parents = append(r.Parents, &Directory{
		Name: drive + `:\`,
		Path: drive + ":",
	})
	for i := range parts {
		r.Parents = append(r.Parents, &Directory{
			Name: parts[i],
			Path: formatDriveAPIPath(drive, parts[:i+1]),
		})
	}
	return r, nil
}

func (f *FileBrowser) readDirCached(absDir string) ([]os.DirEntry, error) {
	if v, found := f.listCache.Get(absDir); found {
		return v.([]os.DirEntry), nil
	}
	start := time.Now()
	v, err := os.ReadDir(absDir)
	if err != nil {
		return nil, err
	}
	elapsed := time.Since(start).Truncate(time.Millisecond)
	log.Infof("Read of %v returned %d entries in %v", absDir, len(v), elapsed)
	f.listCache.Set(absDir, v, cache.DefaultExpiration)
	return v, nil
}

// isSuspectCameraClock reports whether fileModTime looks like an unset or
// reset camera RTC clock (e.g. GoPro dead-battery 2016-01-01, FAT32 1980,
// Unix 1970, or a future clock) rather than a genuine capture timestamp.
func isSuspectCameraClock(fileModTime, fallbackTime, now time.Time) bool {
	if fileModTime.IsZero() {
		return true
	}
	// Pre-2005 timestamps (Unix 1970, FAT32 1980, 2000/2001 camera resets).
	if fileModTime.UTC().Year() < 2005 {
		return true
	}
	// Camera clock set in the future.
	if !now.IsZero() && fileModTime.After(now.Add(24*time.Hour)) {
		return true
	}
	// Camera RTC factory reset near Jan 1 (handles all timezones via [-14h, +7d]
	// around Jan 1 00:00 UTC) when the parent folder is >6 months newer.
	if !fallbackTime.IsZero() && fallbackTime.Sub(fileModTime) > 180*24*time.Hour {
		u := fileModTime.UTC()
		for _, y := range []int{u.Year(), u.Year() + 1} {
			jan1 := time.Date(y, time.January, 1, 0, 0, 0, 0, time.UTC)
			diff := u.Sub(jan1)
			if diff >= -14*time.Hour && diff <= 7*24*time.Hour {
				return true
			}
		}
	}
	return false
}

// effectiveMediaModTime returns fileModTime unless it appears to come from a
// bad/reset camera clock, in which case it falls back to a sane fallbackTime
// (such as the parent directory's filesystem mtime).
func effectiveMediaModTime(fileModTime, fallbackTime, now time.Time) time.Time {
	if isSuspectCameraClock(fileModTime, fallbackTime, now) {
		if !fallbackTime.IsZero() && fallbackTime.UTC().Year() >= 2005 && (now.IsZero() || !fallbackTime.After(now.Add(24*time.Hour))) {
			return fallbackTime
		}
	}
	return fileModTime
}

func (f *FileBrowser) populateEntries(r *Response, absDir string, entries []os.DirEntry, parentPath string, relFor func(string) (string, error)) error {
	tmap := make(map[tkey]*Timelapse)
	tentries := make(map[tkey]os.DirEntry)

	now := time.Now()
	var dirFallback time.Time
	if dirInfo, err := os.Stat(absDir); err == nil && !dirInfo.ModTime().IsZero() {
		dirFallback = dirInfo.ModTime()
	}

	entryNames := make(map[string]bool, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() {
			entryNames[strings.ToLower(entry.Name())] = true
		}
	}

	for _, entry := range entries {
		if excludeRE.MatchString(entry.Name()) {
			continue // Not an interesting file or directory.
		}
		rel, err := relFor(entry.Name())
		if err != nil {
			return err
		}
		if entry.IsDir() {
			var dirModTime string
			if info, err := entry.Info(); err == nil && !info.ModTime().IsZero() {
				dirModTime = info.ModTime().UTC().Format(time.RFC3339)
			}
			r.Dirs = append(r.Dirs, &Directory{
				Name:    entry.Name(),
				Path:    rel,
				ModTime: dirModTime,
			})
			continue
		}

		if IsVideoFilename(entry.Name()) {
			absPath := filepath.Join(absDir, entry.Name())
			size, modTime := statEntry(entry, absPath)
			var vidModTime string
			if modTime > 0 {
				eff := effectiveMediaModTime(time.Unix(0, modTime), dirFallback, now)
				if !eff.IsZero() {
					vidModTime = eff.UTC().Format(time.RFC3339)
				}
			} else if !dirFallback.IsZero() {
				vidModTime = dirFallback.UTC().Format(time.RFC3339)
			}
			r.Videos = append(r.Videos, &VideoTimelapse{
				Name:             entry.Name(),
				Path:             rel,
				ParentPath:       parentPath,
				KindField:        KindVideo,
				FileSize:         size,
				ModTime:          vidModTime,
				IsRenderedOutput: isRenderedOutputVideo(entry.Name(), entryNames),
				absPath:          absPath,
				modTime:          modTime,
				browser:          f,
			})
			continue
		}

		ms := timelapseRE.FindStringSubmatch(entry.Name())
		if ms == nil || len(ms) != 4 {
			continue
		}
		prefix := ms[1]
		numStr := ms[2]
		ext := ms[3]

		var matchEXT bool
		for _, valid := range allowedEXT {
			if strings.ToLower(ext) == valid {
				matchEXT = true
			}
		}
		if !matchEXT {
			continue
		}

		num, err := strconv.Atoi(numStr)
		if err != nil {
			return err
		}

		key := tkey{
			prefix: prefix,
			num:    num,
		}
		tmap[key] = &Timelapse{
			Name:       entry.Name(),
			Path:       rel,
			ParentPath: parentPath,
			Prefix:     prefix,
			Ext:        ext,
			Start:      num,
			NumLen:     len(numStr),
			browser:    f,
		}
		tentries[key] = entry
	}

	for len(tmap) > 0 {
		// Find smallest key.
		var kmin tkey
		var found bool
		for k := range tmap {
			if !found || k.less(kmin) {
				kmin = k
				found = true
			}
		}

		// Count up sequentially and extract all in the same sequence.
		t := tmap[kmin]
		count := 0
		var lastKey tkey
		for idx := t.Start; ; idx++ {
			k := tkey{
				prefix: t.Prefix,
				num:    idx,
			}
			if _, ok := tmap[k]; ok {
				delete(tmap, k)
				lastKey = k
			} else {
				break
			}
			count++
		}
		t.Count = count

		// Stat only one representative frame per sequence so huge NAS directories
		// still get accurate ModTime and approximate sequence size in O(sequences).
		if sampleEntry, ok := tentries[lastKey]; ok {
			if info, err := sampleEntry.Info(); err == nil {
				eff := effectiveMediaModTime(info.ModTime(), dirFallback, now)
				if !eff.IsZero() {
					t.ModTime = eff.UTC().Format(time.RFC3339)
				}
				if info.Size() > 0 {
					t.EstimatedSize = info.Size() * int64(count)
				}
			}
		}

		// And include in the final output set of timelapses.
		r.Timelapses = append(r.Timelapses, t)
	}

	if len(r.Videos) > 1 {
		sort.Slice(r.Videos, func(i, j int) bool {
			if r.Videos[i].IsRenderedOutput != r.Videos[j].IsRenderedOutput {
				return !r.Videos[i].IsRenderedOutput
			}
			return strings.ToLower(r.Videos[i].Name) < strings.ToLower(r.Videos[j].Name)
		})
	}
	return nil
}

// probeVideosWithBudget probes video files concurrently up to budget, using
// cached probe entries without counting against the time budget. Files that
// fail probing (corrupt, audio-only, or actively being written) are filtered
// out; files not yet reached when the budget expires remain listed with
// Probed=false and are probed lazily when opened.
func (f *FileBrowser) probeVideosWithBudget(ctx context.Context, videos []*VideoTimelapse, budget time.Duration) []*VideoTimelapse {
	if len(videos) == 0 {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}

	// Track status per video: 0 = unprobed/keep, 1 = probed ok, -1 = invalid/drop.
	status := make([]int, len(videos))
	var uncached []int

	for i, v := range videos {
		key := videoProbeCacheKey(v.absPath, v.FileSize, v.modTime)
		if f.videoProbeCache != nil {
			if cached, found := f.videoProbeCache.Get(key); found {
				entry := cached.(videoProbeCacheEntry)
				if entry.err != nil {
					status[i] = -1
				} else {
					v.applyMeta(entry.meta)
					status[i] = 1
				}
				continue
			}
		}
		uncached = append(uncached, i)
	}

	if len(uncached) > 0 && budget > 0 {
		probeCtx, cancel := context.WithTimeout(ctx, budget)
		defer cancel()

		workers := maxVideoProbeWorkers
		if len(uncached) < workers {
			workers = len(uncached)
		}
		jobs := make(chan int, len(uncached))
		for _, idx := range uncached {
			jobs <- idx
		}
		close(jobs)

		var wg sync.WaitGroup
		for wi := 0; wi < workers; wi++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for idx := range jobs {
					if probeCtx.Err() != nil {
						return
					}
					v := videos[idx]
					meta, err := f.probeVideo(probeCtx, v.absPath, v.FileSize, v.modTime)
					if err != nil {
						// Do not drop files solely because the browse budget ran out.
						if probeCtx.Err() != nil {
							return
						}
						status[idx] = -1
						continue
					}
					v.applyMeta(meta)
					status[idx] = 1
				}
			}()
		}
		wg.Wait()
	}

	out := make([]*VideoTimelapse, 0, len(videos))
	for i, v := range videos {
		if status[i] >= 0 {
			out = append(out, v)
		}
	}
	return out
}

func (f *FileBrowser) browseProbeBudget() time.Duration {
	if f != nil && f.BrowseProbeBudget > 0 {
		return f.BrowseProbeBudget
	}
	return defaultBrowseProbeBudget
}

func (f *FileBrowser) childProbeBudget() time.Duration {
	if f != nil && f.ChildProbeBudget > 0 {
		return f.ChildProbeBudget
	}
	return defaultChildProbeBudget
}

// listPath lists a directory and (unless dirsOnly is true) peeks one level into
// each direct subdirectory so single-sequence and single-video folders can be
// previewed from the parent view.
func (f *FileBrowser) listPath(ctx context.Context, p string, dirsOnly bool) (*Response, error) {
	r, err := f.scanDir(p)
	if err != nil {
		return nil, err
	}

	if dirsOnly {
		r.Timelapses = nil
		r.Videos = nil
		if absDir, err := f.ResolveDirPath(p); err == nil {
			r.ExistingFiles = existingOutputFiles(absDir)
		}
		return r, nil
	}

	if len(r.Videos) > 0 {
		r.Videos = f.probeVideosWithBudget(ctx, r.Videos, f.browseProbeBudget())
	}

	if len(r.Dirs) == 0 {
		return r, nil
	}
	// Do not peek into every mounted drive at Windows virtual root (avoids
	// waking sleeping disks or stalling on disconnected network shares).
	if f.MultiDrive {
		trimmed := strings.TrimSpace(p)
		if trimmed == "" || trimmed == "." || trimmed == "/" {
			return r, nil
		}
	}

	dirFullPath, _ := f.GetFullPath(p)

	workers := maxChildScanWorkers
	if len(r.Dirs) < workers {
		workers = len(r.Dirs)
	}
	sem := make(chan struct{}, workers)
	var wg sync.WaitGroup

	for _, dir := range r.Dirs {
		if ctx != nil && ctx.Err() != nil {
			break
		}
		if shouldSkipChildPeek(dirFullPath, dir.Name) {
			continue
		}
		wg.Add(1)
		sem <- struct{}{}
		go func(d *Directory) {
			defer wg.Done()
			defer func() { <-sem }()
			if ctx != nil && ctx.Err() != nil {
				return
			}
			child, err := f.scanDir(d.Path)
			if err != nil {
				log.Debugf("Skipping child directory preview for %v: %v", d.Path, err)
				return
			}

			// Ignore previously rendered output videos (sibling .log) during
			// parent subfolder peeking so source-sequence folders keep their
			// subfolder preview card after rendering.
			var sourceVideos []*VideoTimelapse
			for _, v := range child.Videos {
				if !v.IsRenderedOutput {
					sourceVideos = append(sourceVideos, v)
				}
			}
			if len(sourceVideos) > 0 {
				sourceVideos = f.probeVideosWithBudget(ctx, sourceVideos, f.childProbeBudget())
			}

			d.TimelapseCount = len(child.Timelapses)
			d.VideoCount = len(sourceVideos)
			d.SubdirCount = len(child.Dirs)
			if len(child.Timelapses) == 1 && len(sourceVideos) == 0 {
				d.Timelapse = child.Timelapses[0]
			} else if len(child.Timelapses) == 0 && len(sourceVideos) == 1 && sourceVideos[0].Probed {
				d.Video = sourceVideos[0]
			}
		}(dir)
	}
	wg.Wait()

	return r, nil
}

func (f *FileBrowser) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	p := r.Form.Get("path")
	dirsOnly := r.Form.Get("dirsOnly") == "1" || strings.EqualFold(r.Form.Get("dirsOnly"), "true")
	response, err := f.listPath(r.Context(), p, dirsOnly)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	js, err := json.Marshal(response)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write(js)
}

// ServeMkdir handles POST /filebrowser-mkdir to create a single subfolder inside
// an existing browsable directory.
func (f *FileBrowser) ServeMkdir(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Requires POST", http.StatusMethodNotAllowed)
		return
	}
	if err := r.ParseForm(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	parent := r.Form.Get("parent")
	name := r.Form.Get("name")
	createdPath, err := f.CreateDir(parent, name)
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, os.ErrExist) {
			status = http.StatusConflict
		}
		http.Error(w, err.Error(), status)
		return
	}
	js, err := json.Marshal(struct {
		Path string `json:"Path"`
		Name string `json:"Name"`
	}{
		Path: createdPath,
		Name: strings.TrimSpace(name),
	})
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write(js)
}

func (f *FileBrowser) ServeTimelapse(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	p := r.Form.Get("path")
	t, err := f.GetTimelapse(p)
	if t == nil {
		http.Error(w, "timelapse not found", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	js, err := json.Marshal(t.View())
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write(js)
}
