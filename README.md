# Timelapse Queue

[![CI](https://github.com/jheidel/timelapse-queue/actions/workflows/ci.yml/badge.svg)](https://github.com/jheidel/timelapse-queue/actions/workflows/ci.yml)
[![Docker Publish](https://github.com/jheidel/timelapse-queue/actions/workflows/docker.yml/badge.svg)](https://github.com/jheidel/timelapse-queue/actions/workflows/docker.yml)
[![Latest Release](https://img.shields.io/github/v/release/jheidel/timelapse-queue?label=desktop%20release)](https://github.com/jheidel/timelapse-queue/releases/latest)

A fast, user-friendly [FFmpeg](https://ffmpeg.org/) app for turning photo sequences and video files into 1080p and 4K MP4 timelapses ready for editors like Adobe Premiere. Used for the [HikeArt YouTube Channel](https://youtube.com/hikeart).

## Getting Started

The easiest way to use Timelapse Queue is the standalone **Desktop App** for Windows, macOS, and Linux. FFmpeg is bundled inside, so no extra tools or setup are required.

1. **[Download the latest release from GitHub Releases](https://github.com/jheidel/timelapse-queue/releases/latest)**:
   - **Windows:** `.exe` installer or portable `.exe`
   - **macOS (Apple Silicon):** `.dmg` (drag to Applications) or `.zip`
   - **Linux:** `.AppImage` (mark executable and run) or `.deb`
2. **Open Timelapse Queue** and select a folder containing your photos or videos (use **Choose Folder…** to jump to any drive or SD card).
3. **Add one or more image sequences or videos**, tweak crop/extraction rate/effects if you like, and **queue your renders**. Closing the window collapses the app to your system tray so queued renders keep running in the background and notify you when finished.

> **First-run note & code signing:**
> - **Windows:** Free Windows code signing is provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/) (see the [Code Signing Policy](#code-signing-policy)). If SmartScreen appears on unsigned pre-approval builds, click **More info → Run anyway**.
> - **macOS:** Builds are intentionally unsigned because Apple requires a paid ($99/year) Apple Developer subscription. On first launch, right-click **Timelapse Queue** in Applications and choose **Open** (or run `xattr -cr "/Applications/Timelapse Queue.app"` once in Terminal).

*Running on a NAS or want to offload heavyweight renders onto another machine? See the [Docker Server Setup](#docker-server-setup) below.*

## Screenshots

Browse folders and preview single-sequence subfolders directly, or combine multiple parts across folders:

![file browser](docs/browse.png)

Crop, rotate, trim frame ranges, pick 1080p/4K/12MP profiles, and use automatic collision-safe filenames:

![timelapse configuration](docs/setup.png)

Apply photo stacking and creative temporal effects with an instant in-app preview and built-in Effects Guide:

![stacking](docs/stacking.png)

Queue multiple timelapses to process sequentially in the background, then open finished `.mp4` videos in one click:

![queue](docs/queue.png)

## Highlights

- **Video Files as Input:** Turn long MP4, MOV, MKV, or phone/GoPro videos (including multi-chapter clips) into timelapses by extracting frames at any time interval or frame step, with full crop, rotation, auto-deflicker, and stacking effects.
- **Photo Stacking & Creative Effects:** Classic **Lighten** / **Darken**, **Comet Trails**, **True-Color Lighten / Darken** (luminance blending without color fringing), **Motion Blur** (virtual ND long exposure), **Crowd & Traffic Eraser**, **Optical Light Glow**, **Chromatic Time-Echo (Prism)**, **Time-Slice Wave (Slit-Scan)**, **Chronophotography**, and **Motion Energy Glow** — all with fast interactive previews.
- **Auto-Deflicker:** Smooths subtle frame-to-frame brightness flicker during sunrises, sunsets, or shifting exposure.
- **Background Queue:** Renders run sequentially while you keep queuing new clips; completed videos open directly in your default video player (or via **Show in Folder**).

## Uninstalling

- **Windows:** Uninstall via **Settings → Apps** (for the installer) or delete the portable `.exe`.
- **macOS:** Move **Timelapse Queue** from **Applications** to the Trash.
- **Linux:** Run `sudo apt remove timelapse-queue-desktop` (for the `.deb` package) or delete the `.AppImage` file.

---

## Advanced & Self-Hosted Setup

The sections below are intended for advanced users running Timelapse Queue on a NAS, offloading renders to a remote machine, or building from source.

### Docker Server Setup

Timelapse Queue also runs as a self-hosted Docker web server — ideal if your photos live on a **NAS** or you want to **offload heavyweight 4K and photo-stacking renders onto a faster machine** while queuing jobs from any browser on your network.

If you're new to Docker, see [Docker Getting Started](https://docs.docker.com/get-started/). To run the public image from [Docker Hub](https://hub.docker.com/r/jheidel/timelapse-queue/):

```shell
# Point this at a directory containing timelapses you wish to process.
# The path must be absolute.
TIMELAPSE_DIR=/home/jeff/

# Directory where the persistent SQLite queue database (queue.db) is stored.
STATE_DIR=/var/lib/timelapse-queue/

# Optional: client-visible folder prefix used by the Queue page's "Open" button
# (for example, "Z:\" on Windows mapped drives or "/media/timelapses/" on Linux).
OPEN_PATH_PREFIX=/media/timelapses/

docker run \
    -p 8080:80 \
    -e OPEN_PATH_PREFIX="${OPEN_PATH_PREFIX}" \
    --mount type=bind,source=${TIMELAPSE_DIR?},target=/mnt/fsroot \
    --mount type=bind,source=${STATE_DIR?},target=/mnt/state \
    jheidel/timelapse-queue
```

Once it's running, open `http://localhost:8080`. Ensure the user running the container (e.g. `--user UID:GID`) has write permissions to the directory mounted at `/mnt/state`.

### Queue State & Persistence

Queue state is persisted in a SQLite database (`queue.db`) stored under `--state_dir` (defaulting to `/mnt/state` in Docker and your OS app-data directory in the desktop app; leave `--state_dir` empty when running the Go binary directly to keep state in memory only).

- **In-progress jobs on crash/restart:** Active jobs are marked `interrupted` on restart so nothing is silently lost.
- **Queued jobs:** Jobs waiting in `pending` automatically resume processing on startup.
- **Retrying jobs:** Both `interrupted` and `failed` jobs can be re-queued via **Retry** (or `POST /queue-retry?id=<id>`), cleaning up any partial `.mp4` first.
- **Clearing & deleting jobs:** **Remove Finished** clears completed history without touching files on disk. For finished/failed/interrupted MP4 jobs, **Delete** permanently removes the generated `.mp4` and `.mp4.log` (never source photos); use **Remove from Queue** in the `⋮` menu to keep files on disk.
- **Reusing job settings:** Any row's `⋮` menu includes **New with Same Settings** to open Configure prefilled with that job's sequence, crop, frame range, and effect options.

### Opening Finished Videos in Docker (`OPEN_PATH_PREFIX`)

In the desktop app, **Open** works automatically. When running the Docker web server, set `OPEN_PATH_PREFIX` (or `--open_path_prefix`) to the path where your client computer accesses the shared timelapse folder:

- Windows mapped drive: `-e OPEN_PATH_PREFIX='Z:\'`
- Windows UNC share: `-e OPEN_PATH_PREFIX='\\nas\timelapses\'`
- macOS mounted share: `-e OPEN_PATH_PREFIX='/Volumes/timelapses/'`
- Linux mount: `-e OPEN_PATH_PREFIX='/media/timelapses/'`

When configured, completed MP4 jobs show an **Open** button (plus **Copy File Path** in the `⋮` menu). Clicking **Open** the first time walks through a one-click, no-admin `tqopen://` opener setup for Windows (`GET /opener/windows`), macOS (`GET /opener/macos`), or Linux (`GET /opener/linux`) restricted to existing `.mp4` files.

### Software Overview

- **Frontend:** [Lit](https://lit.dev/) + [Material Web](https://material-web.dev/) (Material Design 3), bundled with Vite and embedded into the Go binary via `go-bindata-assetfs`.
- **Backend:** Monolithic [Go](https://golang.org) server using `libjpeg-turbo` (`go-libjpeg`) for fast JPEG decoding, SQLite (`gorm`) for queue persistence, and an [FFmpeg](https://www.ffmpeg.org) subprocess for MP4 encoding (at most one job active at a time).
- **Desktop wrapper (`desktop/`):** Thin Electron shell that runs the exact same embedded Go binary locally on loopback with bundled `ffmpeg-static` and system tray integration.

### Building from Source

#### Go Binary & Docker Image

```shell
# Build the standalone Go binary (requires Go, Node/Yarn, and libjpeg-turbo-dev)
make

# Or build the Docker image
docker build -t timelapse-queue .
```

#### Electron Desktop App

```shell
# 1. Build the embedded Go binary (outputs ./timelapse-queue)
make build

# 2. Copy the binary into desktop/bin/ and install Electron dependencies
mkdir -p desktop/bin
cp timelapse-queue desktop/bin/
cd desktop
npm install

# 3. Run locally or build distributable packages in desktop/dist/
npm start
npm run dist
```

Automated cross-platform desktop releases are built via [GitHub Actions](https://github.com/jheidel/timelapse-queue/actions/workflows/release.yml) and published to [GitHub Releases](https://github.com/jheidel/timelapse-queue/releases) whenever a `v*` tag (such as `v2.1.0`) is pushed or triggered manually.

### Code Signing Policy

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

- **Committers and reviewers:** [@jheidel](https://github.com/jheidel)
- **Approvers:** [@jheidel](https://github.com/jheidel)
- **Privacy policy:** This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. Timelapse Queue runs locally on your machine (or your own self-hosted Docker server) and does not collect analytics, telemetry, or crash reports.
- **Build provenance:** Official desktop releases are built automatically from this public repository via [GitHub Actions](https://github.com/jheidel/timelapse-queue/actions/workflows/release.yml) and published with `SHA256SUMS.txt` checksums.
