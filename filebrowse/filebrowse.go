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
)

var (
	timelapseRE = regexp.MustCompile(`^([^\d]*)(\d+)\.(\w+)$`)

	// Hide the following files & folders from results
	excludeRE = regexp.MustCompile(`^\..*`)

	allowedEXT = []string{"jpg", "jpeg"}
)

type FileBrowser struct {
	// Root is the base of the file system to serve up
	Root string

	// OpenPathPrefix is an optional client-visible display prefix for Root
	// (e.g. "Z:\" or "/media/timelapses/").
	OpenPathPrefix string

	// listCache is the cache used for (possibly expensive) file list operations
	listCache *cache.Cache
}

func NewFileBrowser(root string) *FileBrowser {
	c := cache.New(FilesystemCacheDuration, 5*time.Minute)
	return &FileBrowser{
		Root:      root,
		listCache: c,
	}
}

type Directory struct {
	Name           string     `json:"Name"`
	Path           string     `json:"Path"`
	TimelapseCount int        `json:"TimelapseCount,omitempty"`
	SubdirCount    int        `json:"SubdirCount,omitempty"`
	Timelapse      *Timelapse `json:"Timelapse,omitempty"`
}
type Response struct {
	OpenPathPrefix string `json:"OpenPathPrefix,omitempty"`
	Parents        []*Directory
	Dirs           []*Directory
	Timelapses     []*Timelapse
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

func (f *FileBrowser) GetFullPath(p string) (string, error) {
	root, err := filepath.EvalSymlinks(f.Root)
	if err != nil {
		return "", err
	}
	b, err := filepath.EvalSymlinks(filepath.Join(root, p))
	if err != nil {
		return "", err
	}
	if !isWithinRoot(root, b) {
		return "", errors.New("permission denied, not in root")
	}
	return b, nil
}

func (f *FileBrowser) getSingleTimelapse(p string) (*Timelapse, error) {
	dir, name := path.Split(p)

	contents, err := f.scanDir(dir)
	if err != nil {
		return nil, err
	}

	for _, t := range contents.Timelapses {
		if t.Name == name {
			return t, nil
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
	root, err := filepath.EvalSymlinks(f.Root)
	if err != nil {
		return nil, err
	}
	b, err := filepath.EvalSymlinks(filepath.Join(root, p))
	if err != nil {
		return nil, err
	}
	if !isWithinRoot(root, b) {
		return nil, errors.New("permission denied, not in root")
	}

	var entries []os.DirEntry
	if v, found := f.listCache.Get(b); found {
		entries = v.([]os.DirEntry)
	} else {
		start := time.Now()
		v, err := os.ReadDir(b)
		if err != nil {
			return nil, err
		}
		elapsed := time.Since(start).Truncate(time.Millisecond)
		log.Infof("Read of %v returned %d entries in %v", b, len(v), elapsed)
		f.listCache.Set(b, v, cache.DefaultExpiration)
		entries = v
	}

	r := &Response{}

	tmap := make(map[tkey]*Timelapse)

	// Generate list of directories and timelapse files.
	for _, entry := range entries {
		if excludeRE.MatchString(entry.Name()) {
			continue // Not an interesting file or directory.
		}
		rel, err := filepath.Rel(root, filepath.Join(b, entry.Name()))
		if err != nil {
			return nil, err
		}
		if entry.IsDir() {
			d := &Directory{
				Name: entry.Name(),
				Path: rel,
			}
			r.Dirs = append(r.Dirs, d)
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
			return nil, err
		}

		key := tkey{
			prefix: prefix,
			num:    num,
		}
		tmap[key] = &Timelapse{
			Name:       entry.Name(),
			Path:       rel,
			ParentPath: p,
			Prefix:     prefix,
			Ext:        ext,
			Start:      num,
			NumLen:     len(numStr),
			browser:    f,
		}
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
		for idx := t.Start; ; idx++ {
			k := tkey{
				prefix: t.Prefix,
				num:    idx,
			}
			if _, ok := tmap[k]; ok {
				delete(tmap, k)
			} else {
				break
			}
			count++
		}
		t.Count = count

		// And include in the final output set of timelapses.
		r.Timelapses = append(r.Timelapses, t)
	}

	// Generates list of parents
	rel, err := filepath.Rel(root, b)
	if err != nil {
		return nil, err
	}
	pl := strings.Split(rel, string(os.PathSeparator))
	r.Parents = append(r.Parents, &Directory{
		Name: "[top]",
		Path: ".",
	})
	for i := range pl {
		d := &Directory{
			Name: pl[i],
			Path: filepath.Join(pl[:i+1]...),
		}
		if d.Path != "." {
			r.Parents = append(r.Parents, d)
		}
	}

	r.OpenPathPrefix = f.OpenPathPrefix
	return r, nil
}

// listPath lists a directory and peeks one level into each direct subdirectory
// so single-sequence folders can be previewed and added from the parent view.
func (f *FileBrowser) listPath(ctx context.Context, p string) (*Response, error) {
	r, err := f.scanDir(p)
	if err != nil {
		return nil, err
	}
	if len(r.Dirs) == 0 {
		return r, nil
	}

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
			d.TimelapseCount = len(child.Timelapses)
			d.SubdirCount = len(child.Dirs)
			if len(child.Timelapses) == 1 {
				d.Timelapse = child.Timelapses[0]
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
	response, err := f.listPath(r.Context(), p)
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
