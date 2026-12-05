const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  powerSaveBlocker,
  screen,
  shell,
} = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { osPathToApiPath, apiPathToOsPath } = require('./paths');

// Stable loopback port so localStorage (Quick Access, queue sort) persists
// across desktop launches; falls back to an OS-assigned ephemeral port if busy.
const PREFERRED_PORT = 47891;
const QUEUE_POLL_MS = 2500;
const READY_TIMEOUT_MS = 15000;

let mainWindow = null;
let tray = null;
let backendProc = null;
let backendUrl = '';
let shutdownToken = '';
let pollTimer = null;
let powerBlockerId = null;

let isQuitting = false;
let quitInProgress = false;
let lastActiveJob = null;
let lastPendingCount = 0;
let lastKnownJobStates = new Map();
let settings = {
  minimizeToTray: true,
  trayNoticeShown: false,
  bounds: { width: 1360, height: 880 },
};

// Enforce a single desktop instance so relaunching focuses the tray app.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

app.on('second-instance', () => {
  showMainWindow();
});

function settingsFilePath() {
  return path.join(app.getPath('userData'), 'desktop-settings.json');
}

function loadSettings() {
  try {
    const raw = fs.readFileSync(settingsFilePath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (typeof parsed.minimizeToTray === 'boolean') {
      settings.minimizeToTray = parsed.minimizeToTray;
    }
    if (typeof parsed.trayNoticeShown === 'boolean') {
      settings.trayNoticeShown = parsed.trayNoticeShown;
    }
    if (parsed.bounds && typeof parsed.bounds.width === 'number' && typeof parsed.bounds.height === 'number') {
      settings.bounds = parsed.bounds;
    }
  } catch {
    // Use defaults on first launch.
  }
}

function saveSettings() {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(settingsFilePath(), JSON.stringify(settings, null, 2));
  } catch {
    // Ignore non-fatal settings write failures.
  }
}

function resolveBackendPath() {
  if (process.env.TQ_BACKEND_BIN && fs.existsSync(process.env.TQ_BACKEND_BIN)) {
    return process.env.TQ_BACKEND_BIN;
  }
  const binName = process.platform === 'win32' ? 'timelapse-queue.exe' : 'timelapse-queue';
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'bin', binName)]
    : [
        path.join(__dirname, 'bin', binName),
        path.join(__dirname, '..', binName),
      ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      return c;
    }
  }
  return candidates[0];
}

function resolveFFmpegPath() {
  if (process.env.FFMPEG && fs.existsSync(process.env.FFMPEG)) {
    return process.env.FFMPEG;
  }
  try {
    let ffmpegPath = require('ffmpeg-static');
    if (ffmpegPath && app.isPackaged) {
      ffmpegPath = ffmpegPath.replace('app.asar', 'app.asar.unpacked');
    }
    if (ffmpegPath && fs.existsSync(ffmpegPath)) {
      return ffmpegPath;
    }
  } catch {
    // Fall back to PATH lookup inside the Go backend.
  }
  return '';
}

function isPortAvailable(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => {
      srv.close(() => resolve(true));
    });
  });
}

async function startBackend() {
  const binPath = resolveBackendPath();
  if (!fs.existsSync(binPath)) {
    throw new Error(`Timelapse Queue backend binary not found at:\n${binPath}`);
  }

  const stateDir = app.getPath('userData');
  fs.mkdirSync(stateDir, { recursive: true });

  const port = (await isPortAvailable(PREFERRED_PORT)) ? PREFERRED_PORT : 0;
  shutdownToken = crypto.randomBytes(24).toString('hex');

  const args = [
    '--host', '127.0.0.1',
    '--port', String(port),
    '--local_fs',
    '--watch_mount=false',
    '--allow_shutdown',
    '--state_dir', stateDir,
  ];

  const env = {
    ...process.env,
    TQ_SHUTDOWN_TOKEN: shutdownToken,
  };
  const ffmpegPath = resolveFFmpegPath();
  if (ffmpegPath) {
    env.FFMPEG = ffmpegPath;
  }

  const stderrLines = [];

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, url) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(url);
    };

    const proc = spawn(binPath, args, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    backendProc = proc;

    const timer = setTimeout(() => {
      finish(new Error(`Backend did not become ready within ${READY_TIMEOUT_MS / 1000}s.\n${stderrLines.slice(-10).join('\n')}`));
    }, READY_TIMEOUT_MS);

    let stdoutBuf = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      stdoutBuf += chunk;
      let idx;
      while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, idx).trim();
        stdoutBuf = stdoutBuf.slice(idx + 1);
        const match = /^TIMELAPSE_QUEUE_READY\s+(http:\/\/\S+)$/.exec(line);
        if (match) {
          backendUrl = match[1];
          finish(null, backendUrl);
        }
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      for (const line of chunk.split(/\r?\n/)) {
        if (line.trim()) {
          stderrLines.push(line.trim());
          if (stderrLines.length > 40) stderrLines.shift();
        }
      }
    });

    proc.on('error', (err) => {
      finish(new Error(`Failed to launch backend: ${err.message}`));
    });

    proc.on('exit', (code, signal) => {
      backendProc = null;
      if (!settled) {
        finish(new Error(`Backend exited unexpectedly (code=${code}, signal=${signal}).\n${stderrLines.slice(-10).join('\n')}`));
      } else if (!isQuitting) {
        dialog.showErrorBox(
          'Timelapse Queue Stopped',
          `The local processing server exited unexpectedly (code=${code ?? signal}).\n\n${stderrLines.slice(-6).join('\n')}`
        );
        isQuitting = true;
        app.quit();
      }
    });
  });
}

async function stopBackend() {
  const proc = backendProc;
  if (!proc) {
    return;
  }

  const exitPromise = new Promise((resolve) => {
    proc.once('exit', () => resolve());
  });

  // Trigger clean cross-platform shutdown (cancels active FFmpeg + flushes SQLite).
  if (backendUrl && shutdownToken) {
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 3000);
      await fetch(`${backendUrl}/shutdown`, {
        method: 'POST',
        headers: { 'X-TQ-Shutdown-Token': shutdownToken },
        signal: controller.signal,
      });
      clearTimeout(t);
    } catch {
      // Fall through to signal fallback below.
    }
  }

  const exited = await Promise.race([
    exitPromise.then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 5000)),
  ]);

  if (!exited && backendProc) {
    try {
      backendProc.kill('SIGTERM');
    } catch {}
    await Promise.race([
      exitPromise,
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);
    if (backendProc) {
      try {
        backendProc.kill('SIGKILL');
      } catch {}
    }
  }
}

function clampedBounds() {
  const defaults = { width: 1360, height: 880 };
  const b = settings.bounds || defaults;
  const width = Math.max(480, Math.min(b.width || defaults.width, 3840));
  const height = Math.max(600, Math.min(b.height || defaults.height, 2160));
  if (typeof b.x === 'number' && typeof b.y === 'number') {
    const display = screen.getDisplayMatching({ x: b.x, y: b.y, width, height });
    const area = display.workArea;
    if (
      b.x >= area.x - width + 100 &&
      b.x <= area.x + area.width - 100 &&
      b.y >= area.y &&
      b.y <= area.y + area.height - 80
    ) {
      return { x: b.x, y: b.y, width, height };
    }
  }
  return { width, height };
}

function appIconPath() {
  return path.join(__dirname, 'icons', 'icon.png');
}

function trayIconImage() {
  if (process.platform === 'darwin') {
    const templatePath = path.join(__dirname, 'icons', 'trayTemplate.png');
    if (fs.existsSync(templatePath)) {
      const img = nativeImage.createFromPath(templatePath);
      img.setTemplateImage(true);
      return img;
    }
  }
  const pngPath = path.join(__dirname, 'icons', 'tray.png');
  return nativeImage.createFromPath(fs.existsSync(pngPath) ? pngPath : appIconPath());
}

function showMainWindow(navigateToPage = null) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
  if (navigateToPage) {
    mainWindow.webContents.send('tq:navigate', navigateToPage);
  }
  rebuildTrayMenu();
}

function openInternalPreviewWindow(targetUrl) {
  const parsed = new URL(targetUrl);
  const isImage = parsed.pathname === '/image';
  const isLog = parsed.pathname === '/log';
  const title = isImage ? 'Image Preview - Timelapse Queue' : isLog ? 'FFmpeg Log - Timelapse Queue' : 'Timelapse Queue';

  const child = new BrowserWindow({
    width: isImage ? 1120 : 920,
    height: isImage ? 780 : 680,
    title,
    icon: appIconPath(),
    autoHideMenuBar: true,
    backgroundColor: isImage ? '#111317' : '#ffffff',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  child.webContents.on('before-input-event', (_ev, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') {
      child.close();
    }
  });
  child.loadURL(targetUrl);
}

function setupAppMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { label: 'Quit Timelapse Queue', accelerator: 'Command+Q', click: () => requestQuit() },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'Add Timelapse', accelerator: 'CmdOrCtrl+1', click: () => showMainWindow('browse') },
        { label: 'View Queue', accelerator: 'CmdOrCtrl+2', click: () => showMainWindow('queue') },
        { type: 'separator' },
        ...(isMac
          ? [{ role: 'close' }]
          : [{ label: 'Quit Timelapse Queue', accelerator: 'Ctrl+Q', click: () => requestQuit() }]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createMainWindow() {
  const homeResult = osPathToApiPath(os.homedir());
  const initialPath = homeResult.path || '';
  const bounds = clampedBounds();

  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: 480,
    minHeight: 600,
    title: 'Timelapse Queue',
    icon: appIconPath(),
    autoHideMenuBar: process.platform !== 'darwin',
    backgroundColor: '#f8f9fc',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [
        `--tq-version=${encodeURIComponent(app.getVersion())}`,
        `--tq-initial-path=${encodeURIComponent(initialPath)}`,
      ],
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    rebuildTrayMenu();
  });

  const persistBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized() || mainWindow.isMaximized()) {
      return;
    }
    settings.bounds = mainWindow.getBounds();
    saveSettings();
  };
  mainWindow.on('resize', persistBounds);
  mainWindow.on('move', persistBounds);

  mainWindow.on('show', () => rebuildTrayMenu());
  mainWindow.on('hide', () => rebuildTrayMenu());

  mainWindow.on('close', (event) => {
    if (!isQuitting && settings.minimizeToTray && tray) {
      event.preventDefault();
      mainWindow.hide();
      if (!settings.trayNoticeShown) {
        settings.trayNoticeShown = true;
        saveSettings();
        if (Notification.isSupported()) {
          new Notification({
            title: 'Timelapse Queue is running in the background',
            body: 'Queued timelapses will keep processing. Click the tray icon to reopen.',
            icon: appIconPath(),
          }).show();
        }
      }
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const target = new URL(url);
      const origin = backendUrl ? new URL(backendUrl).origin : '';
      if (origin && target.origin === origin) {
        openInternalPreviewWindow(url);
        return { action: 'deny' };
      }
      if (target.protocol === 'https:' || target.protocol === 'http:') {
        shell.openExternal(url);
        return { action: 'deny' };
      }
    } catch {
      // Ignore malformed URLs.
    }
    return { action: 'deny' };
  });

  mainWindow.loadURL(`${backendUrl}/#/browse`);
}

function formatStatusLabel() {
  if (lastActiveJob) {
    const name = lastActiveJob.Config?.OutputName
      ? `${lastActiveJob.Config.OutputName}${lastActiveJob.Config.RenameOnly ? '' : '.mp4'}`
      : 'timelapse';
    const pct = typeof lastActiveJob.Progress === 'number' ? `${lastActiveJob.Progress}%` : '';
    const extra = lastPendingCount > 0 ? ` · ${lastPendingCount} queued` : '';
    return `Processing ${name}${pct ? ` (${pct})` : ''}${extra}`;
  }
  if (lastPendingCount > 0) {
    return `${lastPendingCount} queued`;
  }
  return 'Idle';
}

function rebuildTrayMenu() {
  if (!tray) {
    return;
  }
  const status = formatStatusLabel();
  tray.setToolTip(`Timelapse Queue - ${status}`);
  const visible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible());

  const menu = Menu.buildFromTemplate([
    { label: `Status: ${status}`, enabled: false },
    { type: 'separator' },
    {
      label: visible ? 'Hide Window' : 'Show Timelapse Queue',
      click: () => {
        if (visible) {
          mainWindow.hide();
        } else {
          showMainWindow();
        }
      },
    },
    {
      label: 'Open Queue',
      click: () => showMainWindow('queue'),
    },
    { type: 'separator' },
    {
      label: 'Minimize to tray on close',
      type: 'checkbox',
      checked: settings.minimizeToTray,
      click: (item) => {
        settings.minimizeToTray = Boolean(item.checked);
        saveSettings();
      },
    },
    { type: 'separator' },
    {
      label: 'Quit Timelapse Queue',
      click: () => requestQuit(),
    },
  ]);
  tray.setContextMenu(menu);
}

function setupTray() {
  tray = new Tray(trayIconImage());
  tray.setToolTip('Timelapse Queue - Idle');
  tray.on('click', () => {
    if (process.platform === 'darwin') {
      return; // macOS opens the tray context menu on click.
    }
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()) {
      mainWindow.hide();
    } else {
      showMainWindow();
    }
  });
  rebuildTrayMenu();
}

function syncPowerSaveBlocker(hasActiveWork) {
  if (hasActiveWork && powerBlockerId === null) {
    powerBlockerId = powerSaveBlocker.start('prevent-app-suspension');
  } else if (!hasActiveWork && powerBlockerId !== null) {
    if (powerSaveBlocker.isStarted(powerBlockerId)) {
      powerSaveBlocker.stop(powerBlockerId);
    }
    powerBlockerId = null;
  }
}

async function pollQueueStatus() {
  if (!backendUrl || isQuitting) {
    return;
  }
  try {
    const resp = await fetch(`${backendUrl}/queue`);
    if (!resp.ok) {
      return;
    }
    const data = await resp.json();
    const jobs = data?.Queue || [];

    const active = jobs.find((j) => j.State === 'active' || j.State === 'cancel') || null;
    const pendingCount = jobs.filter((j) => j.State === 'pending').length;

    // Notify on background job completion or failure when the window isn't focused.
    const windowFocused = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused());
    if (lastKnownJobStates.size > 0 && !windowFocused && Notification.isSupported()) {
      for (const job of jobs) {
        const prev = lastKnownJobStates.get(job.ID);
        if (prev === 'active' && (job.State === 'done' || job.State === 'failed')) {
          const outName = job.Config?.OutputName
            ? `${job.Config.OutputName}${job.Config.RenameOnly ? '' : '.mp4'}`
            : `Job #${job.ID}`;
          const notif = new Notification({
            title: job.State === 'done' ? 'Timelapse Finished' : 'Timelapse Failed',
            body: job.State === 'done' ? `${outName} is ready.` : `${outName} encountered an error.`,
            icon: appIconPath(),
          });
          notif.on('click', () => showMainWindow('queue'));
          notif.show();
        }
      }
    }

    lastKnownJobStates = new Map(jobs.map((j) => [j.ID, j.State]));

    const changed =
      lastActiveJob?.ID !== active?.ID ||
      lastActiveJob?.Progress !== active?.Progress ||
      lastPendingCount !== pendingCount;

    lastActiveJob = active;
    lastPendingCount = pendingCount;
    syncPowerSaveBlocker(Boolean(active) || pendingCount > 0);

    if (changed) {
      rebuildTrayMenu();
    }
  } catch {
    // Ignore transient polling failures during startup/shutdown.
  }
}

async function requestQuit() {
  if (quitInProgress) {
    return;
  }
  if (lastActiveJob) {
    const name = lastActiveJob.Config?.OutputName
      ? `${lastActiveJob.Config.OutputName}${lastActiveJob.Config.RenameOnly ? '' : '.mp4'}`
      : 'a timelapse';
    const res = await dialog.showMessageBox(mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined, {
      type: 'warning',
      buttons: ['Keep Rendering', 'Quit Anyway'],
      defaultId: 0,
      cancelId: 0,
      title: 'Timelapse In Progress',
      message: `Timelapse Queue is still rendering ${name}.`,
      detail: 'If you quit now, the active render will stop and be marked interrupted so you can retry it later.',
    });
    if (res.response !== 1) {
      return;
    }
  }

  quitInProgress = true;
  isQuitting = true;
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  syncPowerSaveBlocker(false);
  await stopBackend();
  app.quit();
}

function registerIpcHandlers() {
  ipcMain.handle('tq:open-path', async (_event, filePath) => {
    const target = String(filePath || '').trim();
    if (!target) {
      return 'Empty file path.';
    }
    if (!target.toLowerCase().endsWith('.mp4')) {
      return 'Only .mp4 video files can be opened directly.';
    }
    try {
      const st = fs.statSync(target);
      if (!st.isFile()) {
        return 'File not found on disk.';
      }
    } catch {
      return 'File not found on disk.';
    }
    return shell.openPath(target);
  });

  ipcMain.handle('tq:show-in-folder', async (_event, filePath) => {
    const target = String(filePath || '').trim();
    if (!target || !fs.existsSync(target)) {
      return 'File not found on disk.';
    }
    shell.showItemInFolder(target);
    return '';
  });

  ipcMain.handle('tq:pick-folder', async (_event, currentApiPath) => {
    const defaultPath = apiPathToOsPath(currentApiPath);
    const opts = {
      title: 'Choose Folder',
      properties: ['openDirectory', 'createDirectory'],
    };
    if (defaultPath && fs.existsSync(defaultPath)) {
      opts.defaultPath = defaultPath;
    }
    const res = await dialog.showOpenDialog(
      mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
      opts
    );
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
      return { canceled: true };
    }
    return osPathToApiPath(res.filePaths[0]);
  });
}

app.on('before-quit', (event) => {
  if (!quitInProgress) {
    event.preventDefault();
    requestQuit();
  }
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (quitInProgress) {
      return;
    }
    quitInProgress = true;
    isQuitting = true;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    syncPowerSaveBlocker(false);
    stopBackend().finally(() => app.exit(0));
  });
}

app.on('activate', () => {
  showMainWindow();
});

app.on('window-all-closed', () => {
  if (isQuitting || !settings.minimizeToTray || !tray) {
    requestQuit();
  }
});

app.whenReady().then(async () => {
  loadSettings();
  setupAppMenu();
  registerIpcHandlers();

  try {
    await startBackend();
  } catch (err) {
    dialog.showErrorBox('Failed to Start Timelapse Queue', err.message || String(err));
    isQuitting = true;
    quitInProgress = true;
    app.quit();
    return;
  }

  setupTray();
  createMainWindow();

  pollQueueStatus();
  pollTimer = setInterval(pollQueueStatus, QUEUE_POLL_MS);
});
