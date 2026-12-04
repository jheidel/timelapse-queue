// Automatic output filename generation, reversible suffix un-parsing, and collision avoidance.

export const FILENAME_RE = /^[a-zA-Z0-9-_ ()]+$/;

export const EFFECT_SLUGS = {
  lighten: 'lighten',
  darken: 'darken',
  comet_lighten: 'comet',
  comet_darken: 'comet_dark',
  luma_lighten: 'lighten_tc',
  luma_darken: 'darken_tc',
  motion_blur_ema: 'blur',
  motion_blur_avg: 'blur_exact',
  crowd_eraser: 'eraser',
  additive_glow: 'glow',
  chromatic_echo: 'prism',
  slit_scan: 'wave',
  chrono_echo: 'chrono',
  motion_glow: 'energy',
};

const DEFAULT_PROFILE_SLUGS = ['1080p', '4k', '12mp', '720p', '2k', '8k', 'original'];
const MAX_AUTO_LENGTH = 48;

export function intervalFilenameSlug(seconds) {
  const n = Number(seconds) || 0;
  if (n <= 0) {
    return '';
  }
  const formatted = Number.isInteger(n) ? String(n) : String(parseFloat(n.toFixed(2)));
  return `${formatted.replace('.', '_')}s`;
}

export function videoStemBaseName(fallbackPath = '') {
  const firstPart = String(fallbackPath || '').split(',')[0].replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!firstPart) {
    return '';
  }
  const parts = firstPart.split('/').filter(Boolean);
  const file = parts[parts.length - 1] || '';
  const stem = file.replace(/\.[^.]+$/, '');
  return sanitizeFilenameBase(stem);
}

/**
 * Extract a short lowercase slug from a profile name (e.g. "4k (3840x2160)" -> "4k").
 */
export function profileSlug(profileName) {
  if (!profileName) {
    return '';
  }
  const token = String(profileName).trim().split(/[\s(]+/)[0] || '';
  return token.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Sanitize a raw string into a clean filename base matching FILENAME_RE.
 */
export function sanitizeFilenameBase(raw) {
  if (!raw) {
    return '';
  }
  return String(raw)
    .replace(/[^a-zA-Z0-9-_ ()]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[_\s-]+|[_\s-]+$/g, '');
}

/**
 * Derive a sensible base name from the timelapse output directory (e.g. "trips/01/" -> "01"),
 * falling back to the timelapse sequence filename or "timelapse" when images live at root.
 */
export function directoryBaseName(outputPath, fallbackPath = '') {
  const isDriveRoot = (seg) => /^[A-Za-z]:$/.test(seg);
  const norm = String(outputPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (norm) {
    const segments = norm.split('/').filter(Boolean);
    const rawLeaf = segments[segments.length - 1] || '';
    if (rawLeaf && !isDriveRoot(rawLeaf)) {
      const leaf = sanitizeFilenameBase(rawLeaf);
      if (leaf) {
        return leaf;
      }
    }
  }
  const firstPart = String(fallbackPath || '').split(',')[0].replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (firstPart) {
    const parts = firstPart.split('/').filter(Boolean);
    // If fallbackPath has a parent folder (e.g. "01/G0011473.JPG"), use that folder name immediately.
    if (parts.length >= 2) {
      const rawParent = parts[parts.length - 2] || '';
      if (rawParent && !isDriveRoot(rawParent)) {
        const parentLeaf = sanitizeFilenameBase(rawParent);
        if (parentLeaf) {
          return parentLeaf;
        }
      }
    }
    const file = parts[parts.length - 1] || '';
    const stem = file.replace(/\.[^.]+$/, '');
    const cleanStem = sanitizeFilenameBase(stem);
    if (cleanStem) {
      return cleanStem;
    }
  }
  return 'timelapse';
}

/**
 * Reversibly peel trailing collision counters (" (2)") and known auto-generated option/effect
 * suffixes ("_skip2", "_comet", "_deflicker", "_4k", "_30fps", etc.) from an existing filename
 * so duplicating a job and changing/disabling options updates the auto filename intuitively.
 */
export function stripAutoSuffixes(name, { knownProfileSlugs = [], renameOnly = false } = {}) {
  let s = String(name || '').trim();
  if (!s) {
    return '';
  }

  // Strip trailing collision counter like " (2)".
  s = s.replace(/\s+\(\d+\)$/, '').trim();

  // For rename-only jobs, strip trailing rename collision counter/underscore (e.g. "01_2_" or "01_").
  if (renameOnly) {
    s = s.replace(/(?:_\d+)?_+$/, '').trim();
  }

  const effectTokens = Object.values(EFFECT_SLUGS)
    .map((slug) => `_${slug}`)
    .sort((a, b) => b.length - a.length);

  const profTokens = [...new Set([...DEFAULT_PROFILE_SLUGS, ...knownProfileSlugs.filter(Boolean)])]
    .map((slug) => `_${slug.toLowerCase()}`)
    .sort((a, b) => b.length - a.length);

  const tryPeel = (cur) => {
    const lower = cur.toLowerCase();

    // _skip<N>
    const skipMatch = /_skip\d+$/i.exec(cur);
    if (skipMatch && skipMatch.index > 0) {
      return cur.slice(0, skipMatch.index);
    }

    // _<N>s or _<N>_<M>s (video extraction interval slug)
    const intervalMatch = /_\d+(?:_\d+)?s$/i.exec(cur);
    if (intervalMatch && intervalMatch.index > 0) {
      return cur.slice(0, intervalMatch.index);
    }

    // _timelapse (default suffix used to avoid colliding with source video file)
    if (lower.endsWith('_timelapse') && cur.length > '_timelapse'.length) {
      return cur.slice(0, -'_timelapse'.length);
    }

    // _<N>fps
    const fpsMatch = /_\d+fps$/i.exec(cur);
    if (fpsMatch && fpsMatch.index > 0) {
      return cur.slice(0, fpsMatch.index);
    }

    // _deflicker
    if (lower.endsWith('_deflicker') && cur.length > '_deflicker'.length) {
      return cur.slice(0, -'_deflicker'.length);
    }

    // Known effect slugs (longest-first so "_comet_dark" beats "_comet")
    for (const tok of effectTokens) {
      if (lower.endsWith(tok) && cur.length > tok.length) {
        return cur.slice(0, -tok.length);
      }
    }

    // Known resolution profile slugs
    for (const tok of profTokens) {
      if (lower.endsWith(tok) && cur.length > tok.length) {
        return cur.slice(0, -tok.length);
      }
    }

    return null;
  };

  // Peel iteratively until no known auto-suffix remains at the end.
  for (let i = 0; i < 10; i++) {
    const next = tryPeel(s);
    if (!next || next === s) {
      break;
    }
    s = next.trim();
  }

  return sanitizeFilenameBase(s);
}

/**
 * Build a concise, collision-free automatic output filename for the current Configure settings.
 */
export function buildAutoFilename({
  basePrefix = '',
  outputPath = '',
  fallbackPath = '',
  isVideo = false,
  extractIntervalSec = 0,
  renameOnly = false,
  skipEnabled = false,
  skip = 1,
  stack = false,
  stackMode = 'lighten',
  deflicker = false,
  profileName = '',
  defaultProfileName = '',
  fps = '60',
  existingFiles = [],
  queuedNames = [],
  maxLength = MAX_AUTO_LENGTH,
} = {}) {
  const rawBase =
    sanitizeFilenameBase(basePrefix) ||
    (isVideo ? videoStemBaseName(fallbackPath) : '') ||
    directoryBaseName(outputPath, fallbackPath);

  // Suffixes in display order, tagged with drop priority when fitting within maxLength.
  const suffixItems = [];
  if (isVideo && Number(extractIntervalSec) > 0) {
    const iSlug = intervalFilenameSlug(extractIntervalSec);
    if (iSlug) {
      suffixItems.push({ token: `_${iSlug}`, priority: 1 });
    }
  } else if (skipEnabled && Number(skip) > 1) {
    suffixItems.push({ token: `_skip${Math.floor(Number(skip))}`, priority: 1 });
  }
  if (!renameOnly && stack) {
    const slug = EFFECT_SLUGS[stackMode] || 'stack';
    suffixItems.push({ token: `_${slug}`, priority: 1 });
  }
  if (!renameOnly && deflicker) {
    suffixItems.push({ token: '_deflicker', priority: 2 });
  }
  if (!renameOnly && profileName && defaultProfileName && profileName !== defaultProfileName) {
    const pSlug = profileSlug(profileName);
    if (pSlug && pSlug !== 'original') {
      suffixItems.push({ token: `_${pSlug}`, priority: 3 });
    }
  }
  if (!renameOnly && fps && String(fps) !== '60') {
    const fpsNum = parseInt(String(fps), 10);
    if (fpsNum > 0) {
      suffixItems.push({ token: `_${fpsNum}fps`, priority: 4 });
    }
  }

  let base = rawBase;
  const totalSuffixLen = suffixItems.reduce((sum, item) => sum + item.token.length, 0);
  let chosen = suffixItems;

  if (base.length + totalSuffixLen > maxLength) {
    // First shorten an overly long directory/base name while keeping at least 16 chars of context.
    const targetBaseLen = Math.max(16, maxLength - totalSuffixLen);
    if (base.length > targetBaseLen) {
      base = base.slice(0, targetBaseLen).replace(/[_\s-]+$/, '') || base.slice(0, targetBaseLen);
    }

    // If still too long, keep suffixes by priority without splitting any token.
    if (base.length + totalSuffixLen > maxLength) {
      const budget = Math.max(0, maxLength - base.length);
      const byPriority = suffixItems.map((item, idx) => ({ ...item, idx })).sort((a, b) => {
        if (a.priority !== b.priority) {
          return a.priority - b.priority;
        }
        return a.idx - b.idx;
      });
      const keptIndices = new Set();
      let used = 0;
      for (const item of byPriority) {
        if (used + item.token.length <= budget) {
          keptIndices.add(item.idx);
          used += item.token.length;
        }
      }
      chosen = suffixItems.filter((_, idx) => keptIndices.has(idx));
    }
  }

  let candidate = base + chosen.map((item) => item.token).join('');
  if (renameOnly) {
    candidate = candidate.replace(/_+$/, '') + '_';
  }

  // Collect case-insensitive taken output names from disk and active/pending/done queue entries.
  const taken = new Set();
  for (const name of existingFiles || []) {
    const s = String(name || '');
    const lower = s.toLowerCase();
    if (!renameOnly && lower.endsWith('.mp4')) {
      taken.add(lower.slice(0, -4));
    } else if (renameOnly && lower.endsWith('000000.jpg')) {
      taken.add(lower.slice(0, -'000000.jpg'.length));
    }
  }
  for (const qName of queuedNames || []) {
    const s = String(qName || '').trim().toLowerCase();
    if (s) {
      taken.add(s);
    }
  }

  if (!taken.has(candidate.toLowerCase())) {
    return candidate;
  }

  // When a video input has no option suffix and collides with its own source
  // filename (e.g. "sunset.mp4"), prefer "sunset_timelapse" over "sunset (2)".
  if (isVideo && !renameOnly && chosen.length === 0) {
    const tlBase = `${base}_timelapse`;
    if (!taken.has(tlBase.toLowerCase())) {
      return tlBase;
    }
    candidate = tlBase;
  }

  for (let n = 2; n < 1000; n++) {
    const next = renameOnly
      ? `${candidate.replace(/_+$/, '')}_${n}_`
      : `${candidate} (${n})`;
    if (!taken.has(next.toLowerCase())) {
      return next;
    }
  }
  return candidate;
}
