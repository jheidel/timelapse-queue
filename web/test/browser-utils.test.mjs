import test from 'node:test';
import assert from 'node:assert/strict';

import {
  defaultBrowserPrefs,
  loadBrowserPrefs,
  saveBrowserPrefs,
  loadOutputDirPref,
  saveOutputDirPref,
  normalizeApiDir,
  rootDisplayLabel,
  formatDisplayDir,
  naturalCompare,
  sortBrowserEntries,
  matchesFilter,
} from '../src/browser-utils.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

test('browser prefs defaults, persistence, and corrupt JSON fallback', () => {
  const storage = createMemoryStorage();

  assert.deepEqual(defaultBrowserPrefs('media'), {
    viewMode: 'grid',
    sortBy: 'name',
    sortDir: 'asc',
  });
  assert.deepEqual(defaultBrowserPrefs('folders'), {
    viewMode: 'details',
    sortBy: 'name',
    sortDir: 'asc',
  });

  assert.deepEqual(loadBrowserPrefs('media', storage), {
    viewMode: 'grid',
    sortBy: 'name',
    sortDir: 'asc',
  });

  saveBrowserPrefs({ viewMode: 'details', sortBy: 'modified', sortDir: 'desc' }, 'media', storage);
  assert.deepEqual(loadBrowserPrefs('media', storage), {
    viewMode: 'details',
    sortBy: 'modified',
    sortDir: 'desc',
  });
  // Picker scope is independent.
  assert.deepEqual(loadBrowserPrefs('folders', storage), {
    viewMode: 'details',
    sortBy: 'name',
    sortDir: 'asc',
  });

  // Invalid values fall back cleanly.
  storage.setItem('tq-browser-prefs', JSON.stringify({ viewMode: 'bogus', sortBy: 'unknown', sortDir: 'sideways' }));
  assert.deepEqual(loadBrowserPrefs('media', storage), defaultBrowserPrefs('media'));

  // Corrupt JSON falls back cleanly.
  storage.setItem('tq-browser-prefs', '{not-json');
  assert.deepEqual(loadBrowserPrefs('media', storage), defaultBrowserPrefs('media'));
});

test('output dir sticky pref round-trip, root path, and reset', () => {
  const storage = createMemoryStorage();

  assert.deepEqual(loadOutputDirPref(storage), { mode: 'source', path: '' });

  saveOutputDirPref({ mode: 'custom', path: '/exports/2026/' }, storage);
  assert.deepEqual(loadOutputDirPref(storage), { mode: 'custom', path: 'exports/2026' });

  // Explicit root custom folder preserves mode='custom' with empty normalized path.
  saveOutputDirPref({ mode: 'custom', path: '.' }, storage);
  assert.deepEqual(loadOutputDirPref(storage), { mode: 'custom', path: '' });

  saveOutputDirPref({ mode: 'source', path: '' }, storage);
  assert.deepEqual(loadOutputDirPref(storage), { mode: 'source', path: '' });

  storage.setItem('tq-output-dir-pref', 'broken');
  assert.deepEqual(loadOutputDirPref(storage), { mode: 'source', path: '' });
});

test('normalizeApiDir handles slashes, dots, and Windows drive roots', () => {
  assert.equal(normalizeApiDir(''), '');
  assert.equal(normalizeApiDir('.'), '');
  assert.equal(normalizeApiDir('/'), '');
  assert.equal(normalizeApiDir('./exports/2026/'), 'exports/2026');
  assert.equal(normalizeApiDir('\\exports\\2026\\'), 'exports/2026');
  assert.equal(normalizeApiDir('c:\\'), 'C:');
  assert.equal(normalizeApiDir('d:/Exports/Trips/'), 'D:/Exports/Trips');
});

test('rootDisplayLabel and formatDisplayDir format POSIX, Windows, and MultiDrive paths', () => {
  assert.equal(rootDisplayLabel({ MultiDrive: true }), 'This PC');
  assert.equal(rootDisplayLabel({ OpenPathPrefix: 'Z:\\' }), 'Z:\\');
  assert.equal(rootDisplayLabel({ OpenPathPrefix: '/media/timelapses' }), '/media/timelapses');
  assert.equal(rootDisplayLabel({ OpenPathPrefix: '/media/timelapses/' }), '/media/timelapses');
  assert.equal(rootDisplayLabel({}), 'Home');

  assert.equal(formatDisplayDir('exports/2026', { openPathPrefix: 'Z:\\' }), 'Z:\\exports\\2026\\');
  assert.equal(formatDisplayDir('', { openPathPrefix: 'Z:\\' }), 'Z:\\');
  assert.equal(formatDisplayDir('exports/2026', { openPathPrefix: '/media/timelapses' }), '/media/timelapses/exports/2026/');
  assert.equal(formatDisplayDir('', { openPathPrefix: '/media/timelapses' }), '/media/timelapses/');
  assert.equal(formatDisplayDir('C:/Users/jeff/Exports', { multiDrive: true }), 'C:\\Users\\jeff\\Exports\\');
  assert.equal(formatDisplayDir('C:', { multiDrive: true }), 'C:\\');
  assert.equal(formatDisplayDir('', { multiDrive: true }), 'This PC');
  assert.equal(formatDisplayDir('exports/2026', {}), 'exports/2026/');
  assert.equal(formatDisplayDir('', {}), 'Home /');
});

test('naturalCompare orders numeric segments naturally', () => {
  const list = ['day10', 'day2', 'day1', 'Day20', 'day3'];
  list.sort(naturalCompare);
  assert.deepEqual(list, ['day1', 'day2', 'day3', 'day10', 'Day20']);
});

test('sortBrowserEntries keeps folders pinned on top across all columns and directions', () => {
  const entries = [
    {
      kind: 'video',
      name: 'clip.mp4',
      item: { Path: 'clip.mp4', Kind: 'video', DisplayName: 'clip.mp4', FileSize: 9000000, DurationSec: 120, ModTime: '2026-04-05T00:00:00Z' },
    },
    {
      kind: 'folder',
      name: 'day10',
      dir: { Name: 'day10', ModTime: '2026-04-10T00:00:00Z' },
      // Even if inner media has a newer or older timestamp, folder rows sort by dir.ModTime
      media: { Count: 200, EstimatedSize: 500000, ModTime: '2026-04-25T00:00:00Z' },
    },
    {
      kind: 'sequence',
      name: 'G0001.JPG',
      item: { Path: 'G0001.JPG', Kind: 'images', Count: 500, EstimatedSize: 2000000, ModTime: '2026-04-15T00:00:00Z' },
    },
    {
      kind: 'folder',
      name: 'day2',
      dir: { Name: 'day2', ModTime: '2026-04-02T00:00:00Z' },
      media: null,
    },
    {
      kind: 'folder',
      name: 'archive',
      dir: { Name: 'archive', ModTime: '2026-04-20T00:00:00Z' },
      media: null,
    },
  ];

  // Name asc: folders naturally sorted above media.
  const byNameAsc = sortBrowserEntries(entries, 'name', 'asc');
  assert.deepEqual(
    byNameAsc.map((e) => e.name),
    ['archive', 'day2', 'day10', 'clip.mp4', 'G0001.JPG']
  );

  // Modified desc: folders still pinned at top, newest first within each group.
  const byModDesc = sortBrowserEntries(entries, 'modified', 'desc');
  assert.deepEqual(
    byModDesc.map((e) => e.name),
    ['archive', 'day10', 'day2', 'G0001.JPG', 'clip.mp4']
  );

  // Size desc: preview folder has 500KB so leads folders; 9MB video leads media.
  const bySizeDesc = sortBrowserEntries(entries, 'size', 'desc');
  assert.deepEqual(
    bySizeDesc.map((e) => e.name),
    ['day10', 'archive', 'day2', 'clip.mp4', 'G0001.JPG']
  );

  // Length desc: video (120s) ahead of images (~8.33s), folders still first.
  const byLenDesc = sortBrowserEntries(entries, 'length', 'desc');
  assert.deepEqual(
    byLenDesc.map((e) => e.name),
    ['day10', 'archive', 'day2', 'clip.mp4', 'G0001.JPG']
  );

  // Type asc: plain folders (0) -> preview folder (1) -> sequence (2) -> video (3).
  const byTypeAsc = sortBrowserEntries(entries, 'type', 'asc');
  assert.deepEqual(
    byTypeAsc.map((e) => e.name),
    ['archive', 'day2', 'day10', 'G0001.JPG', 'clip.mp4']
  );
});

test('matchesFilter matches case-insensitively across supplied fields', () => {
  assert.equal(matchesFilter('sunset', 'Sunset_2026'), true);
  assert.equal(matchesFilter('sunrise', 'Sunset_2026'), false);
  assert.equal(matchesFilter('morning', 'trip/G0001.JPG', 'Morning'), true);
  assert.equal(matchesFilter('g0001', 'trip/G0001.JPG', 'Morning'), true);
  assert.equal(matchesFilter('   ', 'Anything'), true);
});
