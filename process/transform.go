package process

import (
	"context"
	"image"
)

// Transform combines optional rotate, crop, and resize operations into a single
// pipeline stage, skipping no-op steps and reducing the number of concurrent
// full-resolution frames buffered across goroutines.
type Transform struct {
	Rotate *Rotate
	Crop   *Crop
	Resize *Resizer
}

func (t *Transform) Apply(in *image.RGBA) (*image.RGBA, error) {
	img := in
	if t.Rotate != nil && t.Rotate.Degrees != 0 {
		img = t.Rotate.Apply(img)
	}
	var err error
	if t.Crop != nil {
		img, err = t.Crop.Apply(img)
		if err != nil {
			return nil, err
		}
	}
	if t.Resize != nil {
		img, err = t.Resize.Apply(img)
		if err != nil {
			return nil, err
		}
	}
	return img, nil
}

func (t *Transform) Process(ctx context.Context, inc <-chan *image.RGBA, errc chan error) (<-chan *image.RGBA, chan error) {
	outc := make(chan *image.RGBA)
	go func() {
		defer close(outc)
		for img := range inc {
			out, err := t.Apply(img)
			if err != nil {
				errc <- err
				return
			}
			select {
			case <-ctx.Done():
				return
			case outc <- out:
			}
		}
	}()
	return outc, errc
}
