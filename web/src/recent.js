const STORAGE_KEY = 'tq-recent-timelapses';
const LAST_JOB_KEY = 'tq-last-job-config';
const SETUP_PRESET_KEY = 'tq-setup-preset';
const MAX_RECENT = 5;

export function normalizeDirPath(p) {
  if (!p) {
    return '';
  }
  return String(p).replace(/^\/+|\/+$/g, '');
}

/**
 * Extract the parent directory of a timelapse path (e.g. "a/b/G001.JPG" -> "a/b").
 */
export function extractDir(timelapsePath) {
  const clean = normalizeDirPath(timelapsePath);
  if (!clean) {
    return '';
  }
  const lastSlash = clean.lastIndexOf('/');
  if (lastSlash === -1) {
    return '';
  }
  return clean.slice(0, lastSlash);
}

/**
 * Read the last N added timelapse paths from localStorage.
 */
export function getRecentTimelapses(storage = window.localStorage) {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter((item) => typeof item === 'string' && item.trim().length > 0)
      .slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

/**
 * Record a newly added timelapse path (supports comma-separated multi-part paths).
 * Retains only the most recent 5 entries.
 */
export function recordRecentTimelapse(pathStr, storage = window.localStorage) {
  if (!pathStr || typeof pathStr !== 'string') {
    return [];
  }
  const incoming = pathStr
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (!incoming.length) {
    return getRecentTimelapses(storage);
  }
  const existing = getRecentTimelapses(storage);
  const updated = [...incoming.reverse(), ...existing].slice(0, MAX_RECENT);
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
  return updated;
}

/**
 * Compute the longest common directory prefix (by path segment) across timelapse paths.
 */
export function computeCommonDirectory(paths) {
  if (!Array.isArray(paths) || paths.length === 0) {
    return '';
  }
  const segmentLists = paths.map((p) => {
    const dir = extractDir(p);
    return dir ? dir.split('/').filter(Boolean) : [];
  });

  let common = segmentLists[0];
  for (let i = 1; i < segmentLists.length && common.length > 0; i++) {
    const cur = segmentLists[i];
    let matchLen = 0;
    const limit = Math.min(common.length, cur.length);
    while (matchLen < limit && common[matchLen] === cur[matchLen]) {
      matchLen++;
    }
    common = common.slice(0, matchLen);
  }
  return common.join('/');
}

/**
 * Convenience helper returning the computed common directory and sample count.
 */
export function getRecentCommonDirectory(storage = window.localStorage) {
  const recent = getRecentTimelapses(storage);
  if (!recent.length) {
    return { dir: '', count: 0 };
  }
  return {
    dir: computeCommonDirectory(recent),
    count: recent.length,
  };
}

/**
 * Save the last submitted job configuration so users can recreate & tweak it in one click.
 */
export function saveLastJobConfig(config, storage = window.localStorage) {
  if (!config || !config.Path) {
    return;
  }
  try {
    storage.setItem(LAST_JOB_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

/**
 * Load the last submitted job configuration from localStorage, if available.
 */
export function getLastJobConfig(storage = window.localStorage) {
  try {
    const raw = storage.getItem(LAST_JOB_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || typeof parsed.Path !== 'string' || !parsed.Path.trim()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Save a generic job configuration preset (e.g. when duplicating any queued job's settings)
 * keyed by preset ID in sessionStorage so it doesn't overwrite the "last submitted job" shortcut.
 */
export function saveSetupPreset(key, config, storage = window.sessionStorage) {
  if (!key || !config || !config.Path) {
    return;
  }
  try {
    storage.setItem(SETUP_PRESET_KEY, JSON.stringify({ key: String(key), config }));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

/**
 * Load a stored generic setup preset if its key matches.
 */
export function getSetupPreset(key, storage = window.sessionStorage) {
  if (!key) {
    return null;
  }
  try {
    const raw = storage.getItem(SETUP_PRESET_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      parsed.key !== String(key) ||
      !parsed.config ||
      typeof parsed.config !== 'object' ||
      typeof parsed.config.Path !== 'string' ||
      !parsed.config.Path.trim()
    ) {
      return null;
    }
    return parsed.config;
  } catch {
    return null;
  }
}
