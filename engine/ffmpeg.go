package engine

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"image"
	"io"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"timelapse-queue/filebrowse"
	"timelapse-queue/process"
	"timelapse-queue/util"

	"github.com/davecgh/go-spew/spew"
	"github.com/pkg/profile"

	log "github.com/sirupsen/logrus"
)

var (
	progressRE = regexp.MustCompile(`frame=\s*(\d+)`)
)

const (
	watchdogDuration = 5 * time.Minute
	frameDeadline    = 4 * time.Minute
)

// scanLines is bufio.ScanLines, but breaks on \r|\n.
// FFMPEG uses carriage return without newline to implement status updates.
func scanLines(data []byte, atEOF bool) (advance int, token []byte, err error) {
	if atEOF && len(data) == 0 {
		return 0, nil, nil
	}
	if i := bytes.IndexByte(data, '\r'); i >= 0 {
		return i + 1, data[0:i], nil
	}
	if i := bytes.IndexByte(data, '\n'); i >= 0 {
		return i + 1, data[0:i], nil
	}
	if atEOF {
		return len(data), data, nil
	}
	return 0, nil, nil
}

// imageWriter writes RGBA images directly to FFmpeg to be used as rawvideo input.
type imageWriter struct {
	out    io.Writer
	bufOut *bytes.Buffer
}

func newImageWriter(w io.Writer) *imageWriter {
	return &imageWriter{
		out: w,
	}
}

func (w *imageWriter) Write(img *image.RGBA) error {
	sz := img.Rect.Dx() * img.Rect.Dy() * 4
	if len(img.Pix) == sz {
		// Region covers the entire pixel buffer, simply write everything directly to output.
		if _, err := w.out.Write(img.Pix); err != nil {
			return err
		}
		return nil
	}

	// Need to write out one stride at a time.
	// Each frame needs to be complete though for FFmpeg, so use an output buffer.
	if w.bufOut == nil {
		w.bufOut = new(bytes.Buffer)
		w.bufOut.Grow(sz)
	}
	if w.bufOut.Cap() < sz {
		return fmt.Errorf("buffer size unexpectedly too small, want %v got %v", sz, w.bufOut.Cap())
	}
	// TODO(jheidel): the docs seem wrong here since this should be base on img.Rect.Min but it isn't.
	p := 0 // pix.Buf starts at the origin
	for i := 0; i < img.Rect.Dy(); i++ {
		rowEnd := p + img.Rect.Dx()*4
		if rowEnd > len(img.Pix) {
			return fmt.Errorf("unexpected end of pix buf from position %d, size %d", p, len(img.Pix))
		}
		if _, err := w.bufOut.Write(img.Pix[p:rowEnd]); err != nil {
			return err
		}
		p += img.Stride
	}
	if _, err := w.bufOut.WriteTo(w.out); err != nil {
		return err
	}
	return nil
}

func ConvertFFMpeg(pctx context.Context, logger *log.Logger, config Config, timelapse filebrowse.ITimelapse, progress chan<- int) error {
	opts := config.GetConvertOptions()

	ctx, cancelf := context.WithCancel(pctx)
	var bgWg sync.WaitGroup
	// LIFO defer order: cancel ctx first so helper goroutines exit, then wait for
	// them to finish before returning (and before Convert closes logf / progress).
	defer bgWg.Wait()
	defer cancelf()

	outp, err := config.GetOutputProfile()
	if err != nil {
		return err
	}

	imagec, imerrc := timelapse.OpenFrameStream(ctx, config.GetStreamOptions())

	outW, outH := outp.ResolveDimensions(config.GetRegion())
	transform := process.Transform{
		Crop: &process.Crop{
			Region: config.GetRegion(),
		},
		Resize: &process.Resizer{
			Size: image.Point{X: outW, Y: outH},
		},
	}
	if deg := config.GetRotate(); deg != 0 {
		transform.Rotate = &process.Rotate{
			Degrees: deg,
		}
	}
	imagec, imerrc = transform.Process(ctx, imagec, imerrc)

	if opts.Deflicker {
		imagec, imerrc = process.NewDeflicker().Process(ctx, imagec, imerrc)
	}

	if opts.Stack {
		eff, err := process.BuildEffect(process.EffectConfig{
			Mode:   opts.StackMode,
			Window: opts.StackWindow,
			Skip:   opts.StackSkipCount,
			Params: opts.EffectParams,
		})
		if err != nil {
			return err
		}
		imagec, imerrc = eff.Process(ctx, imagec, imerrc)
	}

	// Writes errors both to the system logger and the file logger.
	dualErrorf := func(format string, v ...interface{}) {
		log.Errorf(format, v...)
		logger.Errorf(format, v...)
	}

	// Pull a sample image from the stream (to build config)
	var sample *image.RGBA
	var ok bool
	sampleDeadline := time.NewTimer(frameDeadline)
	select {
	case sample, ok = <-imagec:
		sampleDeadline.Stop()
		if !ok || sample == nil {
			select {
			case err := <-imerrc:
				if err != nil {
					dualErrorf("Failed to fetch a sample image: %v", err)
					return err
				}
			default:
			}
			dualErrorf("No frames decoded from input timelapse")
			return fmt.Errorf("no frames decoded from input timelapse")
		}
	case err := <-imerrc:
		sampleDeadline.Stop()
		if err != nil {
			dualErrorf("Failed to fetch a sample image: %v", err)
			return err
		}
		sample, ok = <-imagec
		if !ok || sample == nil {
			dualErrorf("No frames decoded from input timelapse")
			return fmt.Errorf("no frames decoded from input timelapse")
		}
	case <-ctx.Done():
		sampleDeadline.Stop()
		return ctx.Err()
	case <-sampleDeadline.C:
		dualErrorf("Deadline exceeded fetching sample image")
		return fmt.Errorf("deadline exceeded fetching sample")
	}

	// Watch for future errors on the input channel. Any errors here should abort
	// ffmpeg (by context cancelation).
	bgWg.Add(1)
	go func() {
		defer bgWg.Done()
		select {
		case err, ok := <-imerrc:
			if ok && err != nil {
				dualErrorf("Error reading image: %v", err)
				cancelf() // Abort ffmpeg.
			}
		case <-ctx.Done():
		}
	}()

	// Monitor for cases where FFmpeg becomes non-responsive (stops sending
	// status updates). The watchdog timer is owned exclusively by this goroutine
	// and petted via petc to avoid concurrent Stop/Reset races.
	petc := make(chan struct{}, 1)
	bgWg.Add(1)
	go func() {
		defer bgWg.Done()
		watchdog := time.NewTimer(watchdogDuration)
		defer watchdog.Stop()
		for {
			select {
			case <-watchdog.C:
				dualErrorf("Watchdog expiration: FFmpeg non-responsive after %v, cancelling", watchdogDuration)
				cancelf()
				return
			case <-petc:
				if !watchdog.Stop() {
					select {
					case <-watchdog.C:
					default:
					}
				}
				watchdog.Reset(watchdogDuration)
			case <-ctx.Done():
				return
			}
		}
	}()

	// Cap x264 threads using container-aware GOMAXPROCS so high-core hosts
	// don't spawn unbounded threads (and memory) ignoring container CPU quotas.
	threads := runtime.GOMAXPROCS(0)
	if threads > 8 {
		threads = 8
	}
	if threads < 1 {
		threads = 1
	}

	outFilePath, err := timelapse.GetOutputFullPathInDir(config.GetOutputDir(), config.GetFilename())
	if err != nil {
		dualErrorf("Failed to resolve output file path: %v", err)
		return err
	}

	args := []string{
		"-framerate", fmt.Sprintf("%d", config.GetFPS()),
		"-f", "rawvideo",
		"-pixel_format", "bgr32",
		"-video_size", fmt.Sprintf("%dx%d", sample.Rect.Dx(), sample.Rect.Dy()),
		"-i", "-", // Read from stdin.

		"-c:v", "libx264",
		"-preset", "medium",
		"-crf", "16",
		"-threads", strconv.Itoa(threads),
	}
	args = append(args, outp.FFmpegArgs...)
	args = append(args, []string{
		// Use sliced threading and bounded lookahead to avoid holding dozens
		// of simultaneous full-resolution frames in libx264 (critical at 4K/12MP).
		"-x264opts", "colorprim=bt709:transfer=bt709:colormatrix=bt709:fullrange=off:sliced-threads=1:rc-lookahead=15",

		// Prefix output with logging level.
		"-loglevel", "level+info",
		// Write progress in a parseable format to stdout (pipe:1 works on Unix and Windows).
		"-progress", "pipe:1",

		outFilePath,
	}...)

	cmd := exec.Command(util.LocateFFmpegOrDie(), args...)
	configureFFmpegCmd(cmd)
	stderrPipe, err := cmd.StderrPipe()
	if err != nil {
		return err
	}
	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	pin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}

	logger.Infof("Starting job: %+v", spew.Sdump(config))
	logger.Infof("Running FFmpeg with args: %v", args)

	if err := cmd.Start(); err != nil {
		dualErrorf("Failed to start FFmpeg subprocess: %v", err)
		return err
	}

	// Drain stdout and stderr completely before calling cmd.Wait() (required by
	// os/exec so Wait never closes pipes concurrently with Scanner reads, and so
	// no progress/logger writes occur after ConvertFFMpeg returns).
	var ioWg sync.WaitGroup

	stderr := bufio.NewScanner(stderrPipe)
	stderr.Split(scanLines)
	ioWg.Add(1)
	go func() {
		defer ioWg.Done()
		for stderr.Scan() {
			if s := strings.TrimSpace(stderr.Text()); s != "" {
				logger.Info(s)
			}
		}
		if err := stderr.Err(); err != nil {
			dualErrorf("Error scanning stderr: %v", err)
		}
		logger.Info("FFMPEG stderr channel closed.")
	}()

	stdout := bufio.NewScanner(stdoutPipe)
	ioWg.Add(1)
	go func() {
		defer ioWg.Done()
		for stdout.Scan() {
			l := stdout.Text()

			m := progressRE.FindStringSubmatch(l)
			if len(m) != 2 {
				continue
			}
			i, err := strconv.Atoi(m[1])
			if err != nil {
				log.Errorf("Failed to convert frame number %s to int", m[1])
				continue
			}
			expected := config.GetExpectedFrames(timelapse)
			pct := 0
			if expected > 0 {
				pct = 100 * i / expected
				if pct > 100 {
					pct = 100
				}
				if pct < 0 {
					pct = 0
				}
			}
			select {
			case progress <- pct:
			case <-ctx.Done():
			}
			select {
			case petc <- struct{}{}:
			default:
			}
		}
		if err := stdout.Err(); err != nil {
			dualErrorf("Error scanning stdout: %v", err)
		}
		logger.Info("FFMPEG stdout channel closed.")
	}()

	// Stream images to ffmpeg.
	bgWg.Add(1)
	go func() {
		defer bgWg.Done()
		defer pin.Close()
		imgWriter := newImageWriter(pin)
		// Make sure to include the sample image we took earlier.
		if err := imgWriter.Write(sample); err != nil {
			dualErrorf("Failed to write initial image to ffmpeg: %v", err)
			cancelf()
			return
		}

		for {
			deadline := time.NewTimer(frameDeadline)
			select {
			case <-ctx.Done():
				if !deadline.Stop() {
					select {
					case <-deadline.C:
					default:
					}
				}
				return
			case <-deadline.C:
				dualErrorf("Deadline exceeded waiting for next frame")

				wp := func(s string, o func(*profile.Profile)) {
					outPath, err := timelapse.GetOutputFullPathInDir(config.GetOutputDir(), fmt.Sprintf("timeout_%s_profile", s))
					if err != nil {
						outPath = timelapse.GetOutputFullPath(fmt.Sprintf("timeout_%s_profile", s))
					}
					ppath := profile.ProfilePath(outPath)
					p := profile.Start(o, ppath)
					time.Sleep(10 * time.Second)
					p.Stop()
					dualErrorf("%s profile written to %s", s, outPath)
				}
				wp("cpu", profile.CPUProfile)
				wp("memory", profile.MemProfile)
				wp("mutex", profile.MutexProfile)

				cancelf()
				return
			case img, ok := <-imagec:
				if !deadline.Stop() {
					select {
					case <-deadline.C:
					default:
					}
				}
				if !ok {
					// Done with image sequence.
					return
				}
				if err := imgWriter.Write(img); err != nil {
					dualErrorf("Failed to write image to ffmpeg: %v", err)
					cancelf()
					return
				}

				// Buffered images can be enormous: force GC after each frame to avoid bloat.
				runtime.GC()
			}
		}
	}()

	errc := make(chan error, 1)
	go func() {
		ioWg.Wait()
		errc <- cmd.Wait()
	}()

	donec := ctx.Done()
	var killTimer *time.Timer
	var killc <-chan time.Time
	defer func() {
		if killTimer != nil {
			killTimer.Stop()
		}
	}()

	for {
		select {
		case err := <-errc:
			if err != nil {
				log.Warnf("Conversion failed: %v.", err)
				return err
			}
			log.Info("Conversion succeeded.")
			return nil
		case <-donec:
			donec = nil
			log.Warnf("Context cancel (%v), aborting FFmpeg", ctx.Err())
			logger.Warnf("Context cancel (%v), aborting FFmpeg", ctx.Err())
			if err := interruptFFmpegCmd(cmd); err != nil {
				log.Infof("Failed to signal FFmpeg for context cancel: %v", err)
			}
			killTimer = time.NewTimer(2 * time.Minute)
			killc = killTimer.C
		case <-killc:
			killc = nil
			log.Warnf("FFmpeg cancel taking too long, sending SIGKILL")
			logger.Warnf("FFmpeg cancel taking too long, sending SIGKILL")
			if err := cmd.Process.Signal(os.Kill); err != nil {
				log.Infof("Failed to SIGKILL FFmpeg: %v", err)
			}
		}
	}
}
