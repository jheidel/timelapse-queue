package main

import (
	"context"
	"crypto/subtle"
	"flag"
	"fmt"
	"net"
	"net/http"
	_ "net/http/pprof"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"syscall"
	"time"

	"timelapse-queue/engine"
	"timelapse-queue/filebrowse"
	"timelapse-queue/util"

	assetfs "github.com/elazarl/go-bindata-assetfs"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	log "github.com/sirupsen/logrus"
)

var (
	host           = flag.String("host", "", "Host/IP address to bind web frontend (empty binds all interfaces).")
	port           = flag.Int("port", 8080, "Port to host web frontend (http). Pass 0 to pick an ephemeral port.")
	portSSL        = flag.Int("port_ssl", 8443, "Port to host web frontend (https). Requires cert files set in env.")
	root           = flag.String("root", "/home/jeff", "Filesystem root.")
	localFS        = flag.Bool("local_fs", false, "Browse the local desktop filesystem directly (uses / on Unix and drive roots on Windows, disables mount watcher).")
	watchMount     = flag.Bool("watch_mount", true, "Exit if the media root becomes empty or unreadable (intended for NAS mounts).")
	allowShutdown  = flag.Bool("allow_shutdown", false, "Enable token-authenticated POST /shutdown endpoint for desktop shell lifecycle management.")
	stateDir       = flag.String("state_dir", "", "Directory to persist queue state (SQLite DB). Empty keeps state in memory.")
	openPathPrefix = flag.String("open_path_prefix", "", "Client-visible folder prefix for Open links (e.g. Z:\\ or /media/timelapses/). Falls back to OPEN_PATH_PREFIX env var.")

	// Timestamp that can be set with ldflags for versioning.
	// Expected to be empty, or unix seconds.
	BuildTimestamp string
)

func maxAgeHandler(seconds int, h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/service-worker.js" {
			w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
		} else {
			w.Header().Add("Cache-Control", fmt.Sprintf("max-age=%d, public, must-revalidate, proxy-revalidate", seconds))
		}
		h.ServeHTTP(w, r)
	})
}

func main() {
	flag.Parse()

	// Configure logging.
	customFormatter := new(log.TextFormatter)
	customFormatter.TimestampFormat = "2006-01-02 15:04:05"
	customFormatter.FullTimestamp = true
	log.SetFormatter(customFormatter)

	ffmpegp, err := util.LocateFFmpeg()
	if err != nil {
		log.Errorf("Unable to locate ffmpeg binary: %v", err)
		fmt.Println("Either ensure the ffmpeg binary is in $PATH,")
		fmt.Println("or set the FFMPEG environment variable.")
		os.Exit(1)
		return
	} else {
		log.Infof("Located ffmpeg binary, %v", ffmpegp)
	}

	sigs := make(chan os.Signal, 1)
	signal.Notify(sigs, syscall.SIGINT, syscall.SIGTERM)

	var fb *filebrowse.FileBrowser
	if *localFS {
		if runtime.GOOS == "windows" {
			fb = filebrowse.NewFileBrowser("")
			fb.MultiDrive = true
		} else {
			fb = filebrowse.NewFileBrowser("/")
		}
		fb.LocalFS = true
	} else {
		if *watchMount {
			filebrowse.WatchMountHealthy(*root)
		}
		fb = filebrowse.NewFileBrowser(*root)
	}
	ih := &filebrowse.ImageHost{Browser: fb}
	lh := &filebrowse.LogHost{Browser: fb}

	var dbPath string
	if *stateDir != "" {
		dbPath = filepath.Join(*stateDir, "queue.db")
		log.Infof("Using persistent queue state database at %s", dbPath)
	} else {
		log.Info("No --state_dir configured; using in-memory queue state")
	}
	store, err := engine.OpenJobStore(dbPath)
	if err != nil {
		log.Fatalf("Unable to open queue state database: %v", err)
	}
	defer store.Close()

	jq, err := engine.NewJobQueueWithStore(store, fb)
	if err != nil {
		log.Fatalf("Unable to initialize job queue: %v", err)
	}
	jq.LocalFS = *localFS
	prefix := *openPathPrefix
	if prefix == "" {
		prefix = os.Getenv("OPEN_PATH_PREFIX")
	}
	if prefix == "" && *localFS && !fb.MultiDrive {
		prefix = "/"
	}
	jq.SetOpenPathPrefix(prefix)
	fb.OpenPathPrefix = jq.OpenPathPrefix
	if jq.OpenPathPrefix != "" {
		log.Infof("Configured client Open path prefix: %s", jq.OpenPathPrefix)
	}

	queueCtx, queueCancel := context.WithCancel(context.Background())
	queueDone := make(chan struct{})
	go func() {
		defer close(queueDone)
		jq.Loop(queueCtx)
	}()

	eng := &engine.TestServer{
		Browser: fb,
		Queue:   jq,
	}
	previewer := &engine.PreviewHandler{
		Browser: fb,
	}
	opener := &engine.OpenerHandler{
		OpenPathPrefix: jq.OpenPathPrefix,
	}

	shutdownCh := make(chan struct{}, 1)

	http.Handle("/filebrowser", fb)
	http.HandleFunc("/filebrowser-mkdir", fb.ServeMkdir)
	http.HandleFunc("/timelapse", fb.ServeTimelapse)
	http.Handle("/image", ih)
	http.Handle("/log", lh)
	http.Handle("/convert", eng)
	http.Handle("/preview-effect", previewer)
	http.Handle("/queue", jq)
	http.HandleFunc("/queue-cancel", jq.ServeCancel)
	http.HandleFunc("/queue-remove", jq.ServeRemove)
	http.HandleFunc("/queue-delete", jq.ServeDelete)
	http.HandleFunc("/queue-remove-finished", jq.ServeRemoveFinished)
	http.HandleFunc("/queue-retry", jq.ServeRetry)
	http.HandleFunc("/opener/windows", opener.ServeWindows)
	http.HandleFunc("/opener/macos", opener.ServeMac)
	http.HandleFunc("/opener/linux", opener.ServeLinux)
	http.HandleFunc("/profiles", engine.ServeProfiles)
	http.Handle("/metrics", promhttp.Handler())
	http.Handle("/",
		maxAgeHandler(600,
			http.FileServer(
				&assetfs.AssetFS{Asset: Asset, AssetDir: AssetDir, AssetInfo: AssetInfo, Prefix: "web/build/default"})))
	http.HandleFunc("/build", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		if BuildTimestamp == "" {
			return
		}
		ts, err := strconv.Atoi(BuildTimestamp)
		if err != nil {
			log.Warnf("Ignoring non-integer build timestamp %q", BuildTimestamp)
			return
		}
		t := time.Unix(int64(ts), 0)
		fmt.Fprintf(w, "%s", t.Format("Jan 2, 2006 3:04 PM"))
	})

	if *allowShutdown {
		token := os.Getenv("TQ_SHUTDOWN_TOKEN")
		if token == "" {
			log.Fatalf("--allow_shutdown requires TQ_SHUTDOWN_TOKEN to be set")
		}
		http.HandleFunc("/shutdown", func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodPost {
				http.Error(w, "Requires POST", http.StatusMethodNotAllowed)
				return
			}
			got := r.Header.Get("X-TQ-Shutdown-Token")
			if subtle.ConstantTimeCompare([]byte(got), []byte(token)) != 1 {
				http.Error(w, "Unauthorized", http.StatusUnauthorized)
				return
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("shutting down\n"))
			select {
			case shutdownCh <- struct{}{}:
			default:
			}
		})
	}

	var srv *http.Server
	if cert, key := os.Getenv("SSL_CERT"), os.Getenv("SSL_KEY"); cert != "" && key != "" {
		go func() {
			redirectAddr := net.JoinHostPort(*host, strconv.Itoa(*port))
			log.Infof("Hosting https redirect on %s", redirectAddr)
			err := http.ListenAndServe(redirectAddr, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				http.Redirect(w, r, "https://"+r.Host+r.RequestURI, http.StatusMovedPermanently)
			}))
			log.Infof("HTTP redirect server exited with status %v", err)
		}()
		sslAddr := net.JoinHostPort(*host, strconv.Itoa(*portSSL))
		ln, err := net.Listen("tcp", sslAddr)
		if err != nil {
			log.Fatalf("Failed to listen on %s: %v", sslAddr, err)
		}
		log.Infof("Hosting web frontend on %s (HTTPS)", ln.Addr().String())
		srv = &http.Server{Handler: http.DefaultServeMux}
		go func() {
			if err := srv.ServeTLS(ln, cert, key); err != nil && err != http.ErrServerClosed {
				log.Errorf("HTTPS server exited with status %v", err)
				os.Exit(1)
			}
		}()
	} else {
		listenAddr := net.JoinHostPort(*host, strconv.Itoa(*port))
		ln, err := net.Listen("tcp", listenAddr)
		if err != nil {
			log.Fatalf("Failed to listen on %s: %v", listenAddr, err)
		}
		tcpAddr := ln.Addr().(*net.TCPAddr)
		displayHost := *host
		if displayHost == "" {
			displayHost = "127.0.0.1"
		}
		readyURL := fmt.Sprintf("http://%s", net.JoinHostPort(displayHost, strconv.Itoa(tcpAddr.Port)))
		log.Infof("Hosting web frontend on %s", ln.Addr().String())
		fmt.Printf("TIMELAPSE_QUEUE_READY %s\n", readyURL)
		_ = os.Stdout.Sync()

		srv = &http.Server{Handler: http.DefaultServeMux}
		go func() {
			if err := srv.Serve(ln); err != nil && err != http.ErrServerClosed {
				log.Errorf("HTTP server exited with status %v", err)
				os.Exit(1)
			}
		}()
	}

	select {
	case sig := <-sigs:
		log.Warningf("Caught signal %v, shutting down", sig)
	case <-shutdownCh:
		log.Info("Received authenticated shutdown request")
	}

	if srv != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		_ = srv.Shutdown(ctx)
		cancel()
	}
	queueCancel()
	select {
	case <-queueDone:
		log.Info("Job queue stopped cleanly")
	case <-time.After(5 * time.Second):
		log.Warn("Timed out waiting for job queue shutdown")
	}
}
