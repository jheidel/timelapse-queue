package engine

import (
	"encoding/json"
	"fmt"
	"image"
	"net/http"
)

// ProfileOriginalName preserves the crop region's native resolution (rounded to
// even dimensions for H.264 yuv420p), supporting 720p and vertical phone videos.
const ProfileOriginalName = "Original (Match Crop)"

type Profile struct {
	Name       string
	Width      int
	Height     int
	FFmpegArgs []string
}

// IsOriginal reports whether this profile outputs at the crop region's native
// resolution instead of scaling to fixed Width x Height.
func (p *Profile) IsOriginal() bool {
	return p != nil && p.Width == 0 && p.Height == 0
}

// ResolveDimensions returns the final H.264 output dimensions for region.
// For fixed profiles, it returns (p.Width, p.Height); for Original (Match Crop),
// it rounds the crop region down to the nearest even pixel dimensions.
func (p *Profile) ResolveDimensions(region image.Rectangle) (int, int) {
	if p == nil {
		return 0, 0
	}
	if p.Width > 0 && p.Height > 0 {
		return p.Width, p.Height
	}
	w := region.Dx() &^ 1
	h := region.Dy() &^ 1
	return w, h
}

// Profiles defines the possible output configurations.
var Profiles = []*Profile{
	{
		Name:   "1080p (1920x1080)",
		Width:  1920,
		Height: 1080,
		FFmpegArgs: []string{
			"-level:v", "4.2",
			"-profile:v", "high",
			"-pix_fmt", "yuv420p",
		},
	},
	{
		Name:   "4k (3840x2160)",
		Width:  3840,
		Height: 2160,
		FFmpegArgs: []string{
			"-level:v", "5.2",
			"-profile:v", "high",
			"-pix_fmt", "yuv420p",
		},
	},
	{
		Name:   "12MP (4000x3000)",
		Width:  4000,
		Height: 3000,
		FFmpegArgs: []string{
			"-level:v", "6.2",
			"-profile:v", "high",
			"-pix_fmt", "yuv420p",
		},
	},
	{
		Name:   ProfileOriginalName,
		Width:  0,
		Height: 0,
		FFmpegArgs: []string{
			"-profile:v", "high",
			"-pix_fmt", "yuv420p",
		},
	},
}

func GetProfileByName(name string) (*Profile, error) {
	if name == "" {
		return nil, fmt.Errorf("Output resolution profile not specified")
	}
	for _, p := range Profiles {
		if p.Name == name {
			return p, nil
		}
	}
	return nil, fmt.Errorf("Unknown output resolution profile %q", name)
}

func ServeProfiles(w http.ResponseWriter, r *http.Request) {
	js, err := json.Marshal(Profiles)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write(js)
}
