/**
 * Format a frame count at a given framerate into a human-friendly duration string.
 * Avoids showing "0s" for short non-zero sequences (e.g. 5 frames at 60fps -> "< 0.1s").
 */
export function formatDuration(frames, fps = 60) {
  const count = Number(frames) || 0;
  const rate = Number(fps) || 60;
  if (count <= 0) {
    return '0s';
  }
  const secs = count / rate;
  if (secs < 0.1) {
    return '< 0.1s';
  }
  if (secs < 60) {
    return `${secs.toFixed(1)}s`;
  }
  const mins = Math.floor(secs / 60);
  const rem = Math.round(secs % 60);
  if (rem === 60) {
    return `${mins + 1}m 0s`;
  }
  return `${mins}m ${rem}s`;
}

/**
 * Normalize backend profile labels for display (e.g. "4k (3840x2160)" -> "4K (3840 × 2160)")
 * without altering the underlying string sent to the backend.
 */
export function formatProfileName(name) {
  if (!name) {
    return '';
  }
  return name
    .replace(/\b4k\b/g, '4K')
    .replace(/(\d+)\s*x\s*(\d+)/gi, '$1 × $2');
}

/**
 * Format an ISO timestamp into a concise relative string (e.g. "just now", "4m ago", "2h ago").
 */
export function formatRelativeTime(isoString, nowMs = Date.now()) {
  if (!isoString) {
    return '';
  }
  const ts = Date.parse(isoString);
  if (Number.isNaN(ts) || ts <= 0) {
    return '';
  }
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 10) {
    return 'just now';
  }
  if (diffSec < 60) {
    return `${diffSec}s ago`;
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin}m ago`;
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return `${diffHr}h ago`;
  }
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) {
    return `${diffDay}d ago`;
  }
  const diffMo = Math.floor(diffDay / 30);
  if (diffMo < 12) {
    return `${diffMo}mo ago`;
  }
  return `${Math.floor(diffDay / 365)}y ago`;
}

/**
 * Format an ISO timestamp into a clear human-readable date & time for tooltips.
 */
export function formatDateTime(isoString) {
  if (!isoString) {
    return '';
  }
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime()) || date.getFullYear() <= 1970) {
    return '';
  }
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * Format an ISO timestamp into a compact date for file-browser Details columns
 * (e.g. "Dec 4, 2:15 PM" for the current year, or "Dec 4, 2025" for older years).
 */
export function formatShortDate(isoString, nowDate = new Date()) {
  if (!isoString) {
    return '';
  }
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime()) || date.getFullYear() <= 1970) {
    return '';
  }
  if (date.getFullYear() === nowDate.getFullYear()) {
    return date.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/**
 * Format a duration in seconds as M:SS or H:MM:SS (e.g. 7.4 -> "0:07", 3665 -> "1:01:05").
 */
export function formatTimestamp(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const ss = String(secs).padStart(2, '0');
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${ss}`;
  }
  return `${mins}:${ss}`;
}

/**
 * Format an extraction interval in seconds concisely (e.g. 0.5 -> "0.5s", 1 -> "1s").
 */
export function formatInterval(seconds) {
  const val = Number(seconds) || 0;
  if (val <= 0) {
    return '';
  }
  if (Number.isInteger(val)) {
    return `${val}s`;
  }
  return `${parseFloat(val.toFixed(2))}s`;
}

/**
 * Format video pixel dimensions concisely (e.g. 3840x2160 -> "4K", 1920x1080 -> "1080p").
 */
export function formatVideoResolution(w, h) {
  const width = Number(w) || 0;
  const height = Number(h) || 0;
  if (!width || !height) {
    return '';
  }
  if (width === 3840 && height === 2160) {
    return '4K';
  }
  if (width === 1920 && height === 1080) {
    return '1080p';
  }
  if (width === 1280 && height === 720) {
    return '720p';
  }
  return `${width} × ${height}`;
}

/**
 * Format a byte count into a short human-readable size (e.g. "48.2 MB").
 */
export function formatFileSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) {
    return '';
  }
  if (n >= 1024 * 1024 * 1024) {
    return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  }
  if (n >= 1024 * 1024) {
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (n >= 1024) {
    return `${Math.round(n / 1024)} KB`;
  }
  return `${n} B`;
}
