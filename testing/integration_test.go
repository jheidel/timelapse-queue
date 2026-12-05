package main

import (
	"context"
	"flag"
	"io/ioutil"
	"log"
	"os"
	"os/signal"
	"syscall"
	"testing"
	"time"

	"github.com/chromedp/chromedp"
	"github.com/pillash/mp4util"
)

var (
	address = flag.String("address", "http://localhost:8080", "Address of the timelapse queue instance")

	// TODO: test doesn't work under headless for some reason...

	// For development, run this test with `--wait --headless=false`
	headless = flag.Bool("headless", false, "Whether to run chrome in headless mode")
	wait     = flag.Bool("wait", false, "Whether to wait for SIGTERM")
	cleanup  = flag.Bool("cleanup", true, "Whether to delete generated files once completed")
)

func WaitForTerm() {
	sigs := make(chan os.Signal, 1)
	signal.Notify(sigs, syscall.SIGINT, syscall.SIGTERM)
	<-sigs
}

func TestIntegration(t *testing.T) {
	opts := []chromedp.ExecAllocatorOption{
		chromedp.NoFirstRun,
		chromedp.NoDefaultBrowserCheck,
	}
	if *headless {
		opts = append(opts, chromedp.Headless)
	}

	allocCtx, cancel := chromedp.NewExecAllocator(context.Background(), opts...)
	defer cancel()

	ctx, cancel := chromedp.NewContext(allocCtx, chromedp.WithLogf(log.Printf))
	defer cancel()

	first_folder := `document.querySelector("tq-app").shadowRoot.querySelector("tq-browse").shadowRoot.querySelector("tq-dir-browser").shadowRoot.querySelector("button.dir-button, button.folder-card-header")`

	add_part := `document.querySelector("tq-app").shadowRoot.querySelector("tq-browse").shadowRoot.querySelector("tq-dir-browser").shadowRoot.querySelector("div.files.timelapses > div.timelapse .add-button")`

	new_job := `document.querySelector("tq-app").shadowRoot.querySelector("tq-browse").shadowRoot.querySelector(".finalize")`

	cropper := `document.querySelector("tq-app").shadowRoot.querySelector("tq-setup").shadowRoot.querySelector(".cropper-crop-box")`

	output_filename := `document.querySelector("tq-app").shadowRoot.querySelector("tq-setup").shadowRoot.querySelector("#output-filename").shadowRoot.querySelector("input")`

	add_button := `document.querySelector("tq-app").shadowRoot.querySelector("tq-setup").shadowRoot.querySelector("#add-button")`

	queue_done := `document.querySelector("tq-app").shadowRoot.querySelector("tq-queue").shadowRoot.querySelector("div.queue-item.queue-done")`

	more_button := `document.querySelector("tq-app").shadowRoot.querySelector("tq-queue").shadowRoot.querySelector("div.queue-item.queue-done .more-button")`

	remove_job := `document.querySelector("tq-app").shadowRoot.querySelector("tq-queue").shadowRoot.querySelector("div.queue-item.queue-done .remove-button")`

	// TODO: chromedp.Click doesn't seem to work, uncaught exceptions?

	shortSleep := func(ctx context.Context, _ *chromedp.Target) error {
		// TODO: ideally would replace this with a wait on the polymer dom
		// flush
		time.Sleep(time.Second)
		return nil
	}

	// Clean up our output files once we're finished testing.
	defer func() {
		if *cleanup {
			os.Remove("testdata/output.mp4")
			os.Remove("testdata/output.mp4.log")
		}
	}()

	// Start the test timelapse conversion.
	runCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	if *wait {
		runCtx = ctx
	}
	if err := chromedp.Do(runCtx,
		chromedp.Navigate(*address),
		// Click first folder.
		chromedp.WaitVisible(chromedp.JSPath(first_folder)),
		chromedp.Func(shortSleep),
		chromedp.Evaluate[chromedp.Void](first_folder+".click(); true;"),
		// Add first timelapse.
		chromedp.WaitVisible(chromedp.JSPath(add_part)),
		chromedp.Func(shortSleep),
		chromedp.Evaluate[chromedp.Void](add_part+".click(); true;"),
		// Click new job.
		chromedp.WaitVisible(chromedp.JSPath(new_job)),
		chromedp.Func(shortSleep),
		chromedp.Evaluate[chromedp.Void](new_job+".click(); true;"),
		// Wait for cropper to finish loading.
		chromedp.WaitVisible(chromedp.JSPath(cropper)),
		// Input filename.
		chromedp.WaitVisible(chromedp.JSPath(output_filename)),
		chromedp.Func(shortSleep),
		chromedp.SendKeys(chromedp.JSPath(output_filename), "output"),
		// Add timelapse to the queue.
		chromedp.Func(shortSleep),
		chromedp.Evaluate[chromedp.Void](add_button+".click(); true;"),
		// Wait for timelapse conversion to complete.
		chromedp.Func(shortSleep),
		chromedp.WaitVisible(chromedp.JSPath(queue_done)),
		// Remove the finished job from the row overflow menu.
		chromedp.WaitVisible(chromedp.JSPath(more_button)),
		chromedp.Func(shortSleep),
		chromedp.Evaluate[chromedp.Void](more_button+".click(); true;"),
		chromedp.WaitVisible(chromedp.JSPath(remove_job)),
		chromedp.Func(shortSleep),
		chromedp.Evaluate[chromedp.Void](remove_job+".click(); true;"),
	); err != nil {
		if outLog, err := ioutil.ReadFile("testdata/output.mp4.log"); err != nil {
			log.Printf("FFmpeg output:\n%s", string(outLog))
		}
		t.Fatalf("chromedp run: %v", err)
	}

	log.Printf("Timelapse generation successful")

	if *wait {
		t.Logf("Waiting for Ctrl+C before continuing")
		WaitForTerm()
	}

	// Read and echo the FFmpeg output log
	outLog, err := ioutil.ReadFile("testdata/output.mp4.log")
	if err != nil {
		t.Fatalf("read FFmpeg output log: %v", err)
	}
	log.Printf("FFmpeg output:\n%s", string(outLog))

	// Sanity check that our video file was generated correctly
	if _, err := mp4util.Duration("testdata/output.mp4"); err != nil {
		t.Fatalf("get output mp4 duration: %v", err)
	}
}

func TestIntegrationVideo(t *testing.T) {
	opts := []chromedp.ExecAllocatorOption{
		chromedp.NoFirstRun,
		chromedp.NoDefaultBrowserCheck,
	}
	if *headless {
		opts = append(opts, chromedp.Headless)
	}

	allocCtx, cancel := chromedp.NewExecAllocator(context.Background(), opts...)
	defer cancel()

	ctx, cancel := chromedp.NewContext(allocCtx, chromedp.WithLogf(log.Printf))
	defer cancel()

	firstFolder := `document.querySelector("tq-app").shadowRoot.querySelector("tq-browse").shadowRoot.querySelector("tq-dir-browser").shadowRoot.querySelector("button.dir-button, button.folder-card-header")`
	addVideo := `document.querySelector("tq-app").shadowRoot.querySelector("tq-browse").shadowRoot.querySelector("tq-dir-browser").shadowRoot.querySelector(".video-list .timelapse .add-button")`
	newJob := `document.querySelector("tq-app").shadowRoot.querySelector("tq-browse").shadowRoot.querySelector(".finalize")`
	cropper := `document.querySelector("tq-app").shadowRoot.querySelector("tq-setup").shadowRoot.querySelector(".cropper-crop-box")`
	extractChip := `[...document.querySelector("tq-app").shadowRoot.querySelector("tq-setup").shadowRoot.querySelectorAll(".extract-chip")].find(el => el.textContent.trim() === "0.5s")`
	outputFilename := `document.querySelector("tq-app").shadowRoot.querySelector("tq-setup").shadowRoot.querySelector("#output-filename").shadowRoot.querySelector("input")`
	addButton := `document.querySelector("tq-app").shadowRoot.querySelector("tq-setup").shadowRoot.querySelector("#add-button")`
	queueDone := `document.querySelector("tq-app").shadowRoot.querySelector("tq-queue").shadowRoot.querySelector("div.queue-item.queue-done")`

	shortSleep := func(ctx context.Context, _ *chromedp.Target) error {
		time.Sleep(time.Second)
		return nil
	}

	defer func() {
		if *cleanup {
			os.Remove("testdata/video_output.mp4")
			os.Remove("testdata/video_output.mp4.log")
		}
	}()

	runCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	if *wait {
		runCtx = ctx
	}
	if err := chromedp.Do(runCtx,
		chromedp.Navigate(*address),
		chromedp.WaitVisible(chromedp.JSPath(firstFolder)),
		chromedp.Func(shortSleep),
		chromedp.Evaluate[chromedp.Void](firstFolder+".click(); true;"),
		chromedp.WaitVisible(chromedp.JSPath(addVideo)),
		chromedp.Func(shortSleep),
		chromedp.Evaluate[chromedp.Void](addVideo+".click(); true;"),
		chromedp.WaitVisible(chromedp.JSPath(newJob)),
		chromedp.Func(shortSleep),
		chromedp.Evaluate[chromedp.Void](newJob+".click(); true;"),
		chromedp.WaitVisible(chromedp.JSPath(cropper)),
		chromedp.Func(shortSleep),
		chromedp.Evaluate[chromedp.Void](extractChip+".click(); true;"),
		chromedp.WaitVisible(chromedp.JSPath(outputFilename)),
		chromedp.Func(shortSleep),
		chromedp.Evaluate[chromedp.Void](outputFilename+`.value = ""; `+outputFilename+`.dispatchEvent(new Event("input", {bubbles:true})); true;`),
		chromedp.SendKeys(chromedp.JSPath(outputFilename), "video_output"),
		chromedp.Func(shortSleep),
		chromedp.Evaluate[chromedp.Void](addButton+".click(); true;"),
		chromedp.Func(shortSleep),
		chromedp.WaitVisible(chromedp.JSPath(queueDone)),
	); err != nil {
		if outLog, rErr := ioutil.ReadFile("testdata/video_output.mp4.log"); rErr == nil {
			log.Printf("FFmpeg output:\n%s", string(outLog))
		}
		t.Fatalf("chromedp video run: %v", err)
	}

	if _, err := mp4util.Duration("testdata/video_output.mp4"); err != nil {
		t.Fatalf("get output video mp4 duration: %v", err)
	}
	if _, err := os.Stat("testdata/big_buck_bunny.mp4"); err != nil {
		t.Fatalf("source testdata video missing after test: %v", err)
	}
}
