# Timelapse Queue

[![CI](https://github.com/jheidel/timelapse-queue/actions/workflows/ci.yml/badge.svg)](https://github.com/jheidel/timelapse-queue/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/jheidel/timelapse-queue?label=desktop%20release)](https://github.com/jheidel/timelapse-queue/releases/latest)
[![Build Status](https://app.travis-ci.com/jheidel/timelapse-queue.svg?branch=master)](https://app.travis-ci.com/jheidel/timelapse-queue)

A user-friendly [FFmpeg](https://ffmpeg.org/) frontend for generating timelapses from image sequences, available both as a **local desktop app** (Windows, macOS, Linux) and as a **self-hosted Docker web server**.

Output files are 1080p/4K MP4 files intended to work cleanly with editors like Adobe Premiere.

Run it locally on your own computer via the desktop app, or run it in Docker on an on-site NAS server so any network client can queue timelapses directly on shared storage.

This project is used for the [HikeArt YouTube Channel](https://youtube.com/hikeart).

## Getting Started

### Desktop App (Recommended for Most Users)

The easiest way to use Timelapse Queue on your own computer is the standalone desktop app for **Windows, macOS, and Linux**. It bundles FFmpeg automatically, browses your local files directly, and requires no Docker or command-line setup.

1. Go to the **[GitHub Releases](https://github.com/jheidel/timelapse-queue/releases/latest)** page and download the installer for your system:
   - **Windows (x64):** `TimelapseQueue-...-win-x64.exe` (installer) or `TimelapseQueue-...-win-x64-portable.exe` (no install needed)
   - **macOS (Apple Silicon):** `TimelapseQueue-...-macos-arm64.dmg` (drag to Applications) or `.zip`
   - **Linux (x64):** `TimelapseQueue-...-linux-x86_64.AppImage` (make executable and run) or `TimelapseQueue-...-linux-amd64.deb`
2. Open **Timelapse Queue** — it starts in your home folder and includes a **Choose Folder…** button to jump to any local folder, SD card, or mounted drive.
3. Add one or more image sequences, configure your settings, and queue your renders.

What makes the desktop app convenient:
- **Zero setup:** FFmpeg is bundled inside the app.
- **Background tray processing:** Closing the window minimizes Timelapse Queue to your system tray (menu bar on macOS) so queued timelapses keep rendering in the background, with live progress in the tray menu and desktop notifications when renders finish.
- **One-click video opening:** Finished `.mp4` files open directly in your default video player (plus **Show in Folder** in the row `⋮` menu).

> **First-run note (unsigned builds):**
> - **macOS:** macOS builds are intentionally unsigned because Apple requires a paid ($99/year) Apple Developer subscription to sign and notarize apps. On first launch, right-click **Timelapse Queue** in Applications and choose **Open** (or run `xattr -cr "/Applications/Timelapse Queue.app"` once in Terminal).
> - **Windows:** Until Windows code signing is enabled, SmartScreen may show a warning on first launch — click **More info → Run anyway**.

### Privacy & Code Signing Policy

- **Privacy:** Timelapse Queue runs 100% locally on your machine (or your own Docker server). It does not collect analytics, telemetry, or crash reports, and never sends your photos, videos, or usage data to any external network service.
- **Maintainer roles:** Source commits, reviews, and release approvals are maintained by the repository owner ([@jheidel](https://github.com/jheidel)).
- **Integrity:** Official desktop releases are built automatically from this public repository via [GitHub Actions](https://github.com/jheidel/timelapse-queue/actions/workflows/release.yml) and include `SHA256SUMS.txt` checksums.

### Docker Server (Advanced: NAS & Offloading Heavyweight Rendering)

For more advanced setups, Timelapse Queue also runs as a self-hosted Docker web server. This is ideal if you store photos on a **NAS** or want to **offload heavyweight 4K/stacking timelapse renders onto a separate, faster machine** while queuing jobs from any browser on your network.

If you're new to Docker, see [Docker Getting Started](https://docs.docker.com/get-started/). To run the public Docker image:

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

Once it's running, navigate to http://localhost:8080.

### Queue State & Persistence

Queue state is persisted in a SQLite database (`queue.db`) stored under the
directory passed to `--state_dir` (defaulting to `/mnt/state` in the Docker
image; leave `--state_dir` empty when running the binary directly to keep state
in memory only).

Mount a persistent host directory or Docker volume to `/mnt/state` so queue
history and pending jobs survive container restarts or upgrades:

- **In-progress jobs on crash/restart**: Any job that was actively processing
  when the server stopped or crashed is marked `interrupted` when the server
  starts back up.
- **Queued jobs**: Any jobs that were waiting in the `pending` state before the
  restart automatically resume processing on startup.
- **Retrying jobs**: Both `interrupted` and `failed` jobs can be re-queued via
  the **Retry** button on the Queue page (or `POST /queue-retry?id=<id>`). Any
  partial output `.mp4` left behind by an interrupted or failed run is
  automatically cleaned up before retrying.
- **Clearing finished jobs**: Completed jobs can be cleared in one click via
  **Remove Finished** on the Queue page (or `POST /queue-remove-finished`).
  Removing jobs from the queue does not delete any source or output files.
- **Deleting output files**: For non-rename jobs (`done`, `failed`, or
  `interrupted`), click **Delete** on the row to permanently delete the
  generated `.mp4` and `.mp4.log` files (with a confirmation dialog) and remove
  the job from the queue. Original source photos are never deleted. To remove a
  single job from the queue while keeping its files on disk, use **Remove from
  Queue** in the row's `⋮` menu.
- **Reusing job settings**: Any row's `⋮` menu includes **New with Same
  Settings** to open Configure prefilled with that job's sequence, crop, frame
  range, and stacking/deflicker options.

### Opening Finished Videos (`OPEN_PATH_PREFIX`)

Set the `OPEN_PATH_PREFIX` environment variable (or `--open_path_prefix` flag)
to the path where your client computer accesses the mounted timelapse directory:

- Windows mapped drive: `-e OPEN_PATH_PREFIX='Z:\'`
- Windows UNC share: `-e OPEN_PATH_PREFIX='\\nas\timelapses\'`
- Mac mounted share: `-e OPEN_PATH_PREFIX='/Volumes/timelapses/'`
- Linux mount: `-e OPEN_PATH_PREFIX='/media/timelapses/'`

When configured, completed MP4 jobs on the Queue page display an **Open**
button (plus **Copy File Path** in the `⋮` menu). Clicking **Open** for the
first time opens a guided **Set Up Video Opener** dialog with a one-click,
no-admin installer for Windows (`GET /opener/windows`), Mac (`GET /opener/macos`),
or Linux (`GET /opener/linux`) that registers the `tqopen://` protocol
(restricted to existing `.mp4` files). Once installed and allowed once in your
browser, clicking **Open** launches finished videos directly in your default
media player.

Ensure the user running the container (e.g. `--user UID:GID`) has write
permissions to the directory mounted at `/mnt/state`.

TODO: provide some guidance for running this as a service.

### Photo Stacking, Effects & Auto-Deflicker

In addition to standard MP4 encoding, Timelapse Queue includes a built-in
streaming effects engine (all outputting standard MP4 video) plus a fast
in-browser **Preview Effect** mode and **Effects Guide** dialog in the
Configure view:

- **Standard photography effects**: Classic **Lighten** and **Darken**,
  **Comet Trails** (Lighten & Darken with fading tails), **True-Color Lighten**
  and **Darken** (luminance-based blending without color fringing),
  **Motion Blur** (Smooth ND and Exact Window virtual long exposure),
  **Crowd & Traffic Eraser**, and **Optical Light Glow**.
- **Creative & artistic effects**: **Chromatic Time-Echo (Prism)**,
  **Time-Slice Wave (Slit-Scan)** (smooth wave or discrete photo slices),
  **Chronophotography (Ghost Clones)**, and **Motion Energy Glow**.
- **Auto-Deflicker**: Optional toggle under **Frame Range & Speed** that
  smooths subtle frame-to-frame brightness flicker during sunrises, sunsets,
  or changing camera exposure.

## Software Overview

Timelapses are configured via a web application written using [Lit](https://lit.dev/)
and [Material Web](https://material-web.dev/) (Material Design 3).

The backend is a monolithic [Go](https://golang.org) binary which is
responsible for serving the web frontend as well as processing the timelapses.

The timelapse server reads images sequentially and applies any resizing &
cropping & image stacking effects. The images are then piped to a
[FFmpeg](https://www.ffmpeg.org) binary run as a subprocess which writes out
the video file. The server manages queueing of jobs so that at most one FFmpeg
operation is running at a time.

## Build Instuctions

1) Run `make`
1) Resolve errors (probably missing dependencies)
1) Repeat until success

This project was developed on Ubuntu 18.04 (and will likely work with other
platforms with a couple rough edges).

It has only been tested on Google Chrome and may encounter issues with other
browsers.

To build the Docker image:

```
docker build -t timelapse-queue .
```

Also available on Docker Hub:

https://hub.docker.com/r/jheidel/timelapse-queue/

### Building the Electron Desktop App Locally

The Electron desktop app in `desktop/` wraps the exact same Go binary (with the web frontend embedded) and bundles FFmpeg via `ffmpeg-static`:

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

Automated cross-platform desktop builds are published to [GitHub Releases](https://github.com/jheidel/timelapse-queue/releases) via GitHub Actions whenever a `v*` tag (such as `v2.1.0`) is pushed or triggered manually.

## Project Status

Initial implementation complete. Some further development is planned as I have
time, mostly for an archival feature to convert large image sequences into a
high quality 4k archive format which can later be re-processed into timelapses.

## Screenshots

A timelapse job starts with a file browser. Images are grouped into timelapse sequences.

![file browser](docs/browse.png)

The timelapse job then requires some simple configuration.

![timelapse configuration](docs/setup.png)

Photo stacking and creative temporal effects are available with an instant
in-browser preview and built-in Effects Guide.

![stacking](docs/stacking.png)

Timelapse jobs go into a queue and are processed sequentially using FFmpeg.

![queue](docs/queue.png)
