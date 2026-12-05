import {
  formatDuration,
  formatTimestamp,
  formatVideoResolution,
  formatFileSize,
} from './format.js';

const PREFS_KEYS = {
  media: 'tq-browser-prefs',
  folders: 'tq-picker-prefs',
};
const OUTPUT_DIR_KEY = 'tq-output-dir-pref';

const VALID_VIEWS = new Set(['grid', 'list', 'details']);
const VALID_SORTS = new Set(['name', 'modified', 'length', 'size', 'type']);
const VALID_DIRS = new Set(['asc', 'desc']);

function defaultStorage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function defaultBrowserPrefs(scope = 'media') {
  return {
    viewMode: scope === 'folders' ? 'details' : 'grid',
    sortBy: 'name',
    sortDir: 'asc',
  };
}

export function loadBrowserPrefs(scope = 'media', storage = defaultStorage()) {
  const defaults = defaultBrowserPrefs(scope);
  const key = PREFS_KEYS[scope] || PREFS_KEYS.media;
  if (!storage) {
    return defaults;
  }
  try {
    const raw = storage.getItem(key);
    if (!raw) {
      return defaults;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return defaults;
    }
    const viewMode = VALID_VIEWS.has(parsed.viewMode) ? parsed.viewMode : defaults.viewMode;
    const sortBy = VALID_SORTS.has(parsed.sortBy) ? parsed.sortBy : defaults.sortBy;
    const sortDir = VALID_DIRS.has(parsed.sortDir) ? parsed.sortDir : defaults.sortDir;
    return { viewMode, sortBy, sortDir };
  } catch {
    return defaults;
  }
}

export function saveBrowserPrefs(prefs, scope = 'media', storage = defaultStorage()) {
  if (!storage || !prefs) {
    return;
  }
  const defaults = defaultBrowserPrefs(scope);
  const key = PREFS_KEYS[scope] || PREFS_KEYS.media;
  const clean = {
    viewMode: VALID_VIEWS.has(prefs.viewMode) ? prefs.viewMode : defaults.viewMode,
    sortBy: VALID_SORTS.has(prefs.sortBy) ? prefs.sortBy : defaults.sortBy,
    sortDir: VALID_DIRS.has(prefs.sortDir) ? prefs.sortDir : defaults.sortDir,
  };
  try {
    storage.setItem(key, JSON.stringify(clean));
  } catch {
    // Ignore storage quota or restricted-mode errors.
  }
}

export function loadOutputDirPref(storage = defaultStorage()) {
  const fallback = { mode: 'source', path: '' };
  if (!storage) {
    return fallback;
  }
  try {
    const raw = storage.getItem(OUTPUT_DIR_KEY);
    if (!raw) {
      return fallback;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return fallback;
    }
    if (parsed.mode === 'custom' && typeof parsed.path === 'string') {
      return { mode: 'custom', path: normalizeApiDir(parsed.path) };
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function saveOutputDirPref(pref, storage = defaultStorage()) {
  if (!storage) {
    return;
  }
  const clean =
    pref && pref.mode === 'custom' && typeof pref.path === 'string'
      ? { mode: 'custom', path: normalizeApiDir(pref.path) }
      : { mode: 'source', path: '' };
  try {
    storage.setItem(OUTPUT_DIR_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage quota or restricted-mode errors.
  }
}

export function normalizeApiDir(p) {
  if (!p) {
    return '';
  }
  let s = String(p).trim().replace(/\\/g, '/');
  if (!s || s === '.' || s === '/') {
    return '';
  }
  // Preserve Windows drive root form ("C:" or "C:/Exports").
  if (/^[A-Za-z]:\/?$/.test(s)) {
    return `${s[0].toUpperCase()}:`;
  }
  if (/^[A-Za-z]:\//.test(s)) {
    return `${s[0].toUpperCase()}:${s.slice(2).replace(/\/+$/, '')}`;
  }
  s = s.replace(/^\.\/+/, '').replace(/^\/+|\/+$/g, '');
  return s === '.' ? '' : s;
}

export function rootDisplayLabel(response) {
  if (response?.MultiDrive) {
    return 'This PC';
  }
  const raw = (response?.OpenPathPrefix || '').trim();
  if (!raw) {
    return 'Home';
  }
  if (/^[A-Za-z]:\\$/.test(raw) || raw === '/') {
    return raw;
  }
  return raw.replace(/[\\/]+$/, '');
}

/**
 * Format an API directory path into a clean human-readable folder path for
 * display in Save Location, Folder Picker footer, and Job Summary.
 */
export function formatDisplayDir(dirPath, { openPathPrefix = '', multiDrive = false } = {}) {
  const norm = normalizeApiDir(dirPath);
  if (multiDrive || /^[A-Za-z]:(?:\/|$)/.test(norm)) {
    if (!norm) {
      return 'This PC';
    }
    const drive = norm[0].toUpperCase();
    const rest = norm.slice(2).replace(/^\/+|\/+$/g, '');
    return rest ? `${drive}:\\${rest.replace(/\//g, '\\')}\\` : `${drive}:\\`;
  }

  const prefix = String(openPathPrefix || '').trim();
  if (prefix) {
    const isWin = prefix.includes('\\') || /^[A-Za-z]:/.test(prefix);
    const sep = isWin ? '\\' : '/';
    const base = prefix.replace(/[\\/]+$/, '') + sep;
    if (!norm) {
      return base;
    }
    const sub = isWin ? norm.replace(/\//g, '\\') : norm;
    return `${base}${sub}${sep}`;
  }

  if (!norm) {
    return 'Home /';
  }
  return `${norm}/`;
}

export function isVideoItem(item) {
  return item?.Kind === 'video';
}

export function isPreviewDir(dir) {
  if (!dir) {
    return false;
  }
  return (
    (dir.TimelapseCount === 1 && !dir.VideoCount && Boolean(dir.Timelapse)) ||
    (!dir.TimelapseCount && dir.VideoCount === 1 && Boolean(dir.Video))
  );
}

export function itemSubtitle(item) {
  if (!item) {
    return '';
  }
  if (!isVideoItem(item)) {
    const count = item.Count || 0;
    return `${count} ${count === 1 ? 'image' : 'images'} · ${formatDuration(count, 60)} at 60 fps`;
  }
  if (item.Probed && item.DurationSec > 0) {
    const parts = [formatTimestamp(item.DurationSec)];
    if (item.SourceFPS > 0) {
      parts.push(`${Math.round(item.SourceFPS)} fps`);
    }
    const res = formatVideoResolution(item.Width, item.Height);
    if (res) {
      parts.push(res);
    }
    return parts.join(' · ');
  }
  const sz = formatFileSize(item.FileSize);
  return sz ? `Video · ${sz}` : 'Video';
}

export function itemSizeDisplay(item) {
  if (!item) {
    return '';
  }
  if (isVideoItem(item)) {
    return formatFileSize(item.FileSize);
  }
  if (item.EstimatedSize > 0) {
    return `~${formatFileSize(item.EstimatedSize)}`;
  }
  return '';
}

export function folderBadgeInfo(dir) {
  const seqCount = dir?.TimelapseCount || 0;
  const videoCount = dir?.VideoCount || 0;
  const mediaCount = seqCount + videoCount;
  const subCount = dir?.SubdirCount || 0;

  let badgeText = '';
  if (seqCount > 0 && videoCount > 0) {
    badgeText = `${mediaCount} items`;
  } else if (seqCount > 1) {
    badgeText = `${seqCount} sequences`;
  } else if (videoCount > 1) {
    badgeText = `${videoCount} videos`;
  } else if (subCount > 0) {
    badgeText = `${subCount} ${subCount === 1 ? 'folder' : 'folders'}`;
  }

  const titleParts = [];
  if (seqCount > 0) {
    titleParts.push(`${seqCount} ${seqCount === 1 ? 'image sequence' : 'image sequences'}`);
  }
  if (videoCount > 0) {
    titleParts.push(`${videoCount} ${videoCount === 1 ? 'video' : 'videos'}`);
  }
  if (subCount > 0) {
    titleParts.push(`${subCount} ${subCount === 1 ? 'subfolder' : 'subfolders'}`);
  }

  return {
    badgeText,
    isMulti: mediaCount > 1,
    summaryText: titleParts.join(', '),
    title: titleParts.length ? `${dir.Name} (${titleParts.join(', ')})` : dir?.Name || '',
  };
}

export function naturalCompare(a, b) {
  return String(a || '').localeCompare(String(b || ''), undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

function parseIsoMs(iso) {
  if (!iso) {
    return 0;
  }
  const ts = Date.parse(iso);
  return Number.isNaN(ts) ? 0 : ts;
}

export function entryModTimeMs(entry) {
  if (!entry) {
    return 0;
  }
  if (entry.kind === 'folder') {
    const dirTs = parseIsoMs(entry.dir?.ModTime);
    const mediaTs = parseIsoMs(entry.media?.ModTime);
    return Math.max(dirTs, mediaTs);
  }
  return parseIsoMs(entry.item?.ModTime);
}

export function entrySizeBytes(entry) {
  if (!entry) {
    return 0;
  }
  const target = entry.kind === 'folder' ? entry.media : entry.item;
  if (!target) {
    return 0;
  }
  if (isVideoItem(target)) {
    return Number(target.FileSize) || 0;
  }
  return Number(target.EstimatedSize) || 0;
}

export function entryLengthRank(entry) {
  if (!entry) {
    return 0;
  }
  const target = entry.kind === 'folder' ? entry.media : entry.item;
  if (!target) {
    return 0;
  }
  if (isVideoItem(target)) {
    if (target.DurationSec > 0) {
      return Number(target.DurationSec);
    }
    return (Number(target.Count) || 0) / 30;
  }
  return (Number(target.Count) || 0) / 60;
}

export function entryTypeRank(entry) {
  if (!entry) {
    return 99;
  }
  if (entry.kind === 'folder') {
    return entry.media ? 1 : 0;
  }
  if (entry.kind === 'sequence') {
    return 2;
  }
  if (entry.item?.IsRenderedOutput) {
    return 4;
  }
  return 3;
}

/**
 * Sort normalized browser entries:
 *   { kind: 'folder' | 'sequence' | 'video', name, dir?, item?, media? }
 * Keeps folders pinned at top when foldersFirst is true.
 */
export function sortBrowserEntries(entries, sortBy = 'name', sortDir = 'asc', { foldersFirst = true } = {}) {
  const dirMul = sortDir === 'desc' ? -1 : 1;
  return [...(entries || [])].sort((a, b) => {
    if (foldersFirst) {
      const aFolder = a.kind === 'folder';
      const bFolder = b.kind === 'folder';
      if (aFolder !== bFolder) {
        return aFolder ? -1 : 1;
      }
    }

    let cmp = 0;
    if (sortBy === 'modified') {
      cmp = entryModTimeMs(a) - entryModTimeMs(b);
    } else if (sortBy === 'size') {
      cmp = entrySizeBytes(a) - entrySizeBytes(b);
    } else if (sortBy === 'length') {
      cmp = entryLengthRank(a) - entryLengthRank(b);
    } else if (sortBy === 'type') {
      cmp = entryTypeRank(a) - entryTypeRank(b);
    } else {
      cmp = naturalCompare(a.name, b.name);
    }

    if (cmp !== 0) {
      return cmp * dirMul;
    }
    return naturalCompare(a.name, b.name);
  });
}

export function matchesFilter(query, ...fields) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) {
    return true;
  }
  return fields.some((f) => String(f || '').toLowerCase().includes(q));
}
