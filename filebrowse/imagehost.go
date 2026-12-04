package filebrowse

import (
	"context"
	"net/http"
	"strconv"
)

const (
	ThumbSize = 200
)

type ImageHost struct {
	Browser *FileBrowser
}

func (h *ImageHost) writeImage(ctx context.Context, rel string, idx string, thumb bool, w http.ResponseWriter) error {
	var err error
	i := 0
	if idx != "" {
		i, err = strconv.Atoi(idx)
		if err != nil {
			return err
		}
	}

	t, err := h.Browser.GetTimelapse(rel)
	if err != nil {
		return err
	}

	return t.WriteFrameJPEG(ctx, i, thumb, w)
}

func (h *ImageHost) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	rel := r.Form.Get("path")
	idx := r.Form.Get("index")
	thumb := r.Form.Get("thumb") != ""
	w.Header().Set("Content-Type", "image/jpeg")
	if err := h.writeImage(r.Context(), rel, idx, thumb, w); err != nil {
		if r.Context().Err() != nil {
			return
		}
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}
