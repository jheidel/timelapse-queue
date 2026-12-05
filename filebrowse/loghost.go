package filebrowse

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

type LogHost struct {
	Browser *FileBrowser
}

func (h *LogHost) resolveLogPath(timelapsePath, outputDir, name string) (string, error) {
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, `/\`) || filepath.Base(name) != name {
		return "", fmt.Errorf("invalid log filename %q", name)
	}
	if !strings.HasSuffix(strings.ToLower(name), ".log") {
		return "", fmt.Errorf("log filename must end with .log")
	}

	if strings.TrimSpace(outputDir) != "" {
		return h.Browser.ResolveDirOutputPath(outputDir, name)
	}

	if t, err := h.Browser.GetTimelapse(timelapsePath); err == nil && t != nil {
		return t.GetOutputFullPath(name), nil
	}

	// Fallback if the source media was moved/deleted after rendering.
	firstPart := strings.Split(strings.TrimSpace(timelapsePath), ",")[0]
	dir := filepath.ToSlash(filepath.Dir(filepath.FromSlash(firstPart)))
	if dir == "." {
		dir = ""
	}
	return h.Browser.ResolveDirOutputPath(dir, name)
}

func (h *LogHost) writeLog(timelapsePath, outputDir, name string, w http.ResponseWriter) error {
	fullPath, err := h.resolveLogPath(timelapsePath, outputDir, name)
	if err != nil {
		return err
	}

	txt, err := os.Open(fullPath)
	if err != nil {
		return err
	}
	defer txt.Close()

	w.Header().Set("Content-Type", "text/plain; charset=UTF-8")
	_, err = io.Copy(w, txt)
	return err
}

func (h *LogHost) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	timelapsePath := r.Form.Get("path")
	outputDir := r.Form.Get("dir")
	name := r.Form.Get("name")
	if err := h.writeLog(timelapsePath, outputDir, name, w); err != nil {
		if os.IsNotExist(err) {
			http.Error(w, err.Error(), http.StatusNotFound)
			return
		}
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}
