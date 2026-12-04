package process

import "math"

// Precomputed sRGB <-> Linear RGB lookup tables so linear-light motion blur
// and optical accumulation run in O(1) array lookups with zero math.Pow in
// inner pixel loops.
var (
	// sRGBToLin16 maps 8-bit sRGB [0..255] to 16-bit linear light [0..65535].
	sRGBToLin16 [256]uint16
	// lin12ToSRGB maps 12-bit linear light [0..4095] back to 8-bit sRGB [0..255].
	lin12ToSRGB [4096]uint8
)

func init() {
	for i := 0; i < 256; i++ {
		s := float64(i) / 255.0
		var lin float64
		if s <= 0.04045 {
			lin = s / 12.92
		} else {
			lin = math.Pow((s+0.055)/1.055, 2.4)
		}
		v := math.Round(lin * 65535.0)
		if v < 0 {
			v = 0
		} else if v > 65535 {
			v = 65535
		}
		sRGBToLin16[i] = uint16(v)
	}

	for i := 0; i < 4096; i++ {
		lin := float64(i) / 4095.0
		var s float64
		if lin <= 0.0031308 {
			s = lin * 12.92
		} else {
			s = 1.055*math.Pow(lin, 1.0/2.4) - 0.055
		}
		v := math.Round(s * 255.0)
		if v < 0 {
			v = 0
		} else if v > 255 {
			v = 255
		}
		lin12ToSRGB[i] = uint8(v)
	}
}

// linear16ToSRGB converts a 16-bit linear value [0..65535] back to 8-bit sRGB.
func linear16ToSRGB(v uint32) uint8 {
	idx := (v + 8) >> 4
	if idx > 4095 {
		idx = 4095
	}
	return lin12ToSRGB[idx]
}
