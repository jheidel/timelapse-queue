async function fetchJson(url) {
  const resp = await fetch(url);
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(text.trim() || `Request failed (${resp.status})`);
  }
  return resp.json();
}

async function postForm(url, fields = {}) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) {
    body.set(k, String(v));
  }
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(text.trim() || `Request failed (${resp.status})`);
  }
  return text;
}

export function fetchDirectory(path = '', { dirsOnly = false } = {}) {
  const qs = new URLSearchParams({ path: path || '' });
  if (dirsOnly) {
    qs.set('dirsOnly', '1');
  }
  return fetchJson(`/filebrowser?${qs.toString()}`);
}

export async function createDirectory(parent, name) {
  const text = await postForm('/filebrowser-mkdir', {
    parent: parent || '',
    name: name || '',
  });
  return JSON.parse(text);
}

export function fetchTimelapse(path) {
  const qs = new URLSearchParams({ path: path || '' });
  return fetchJson(`/timelapse?${qs.toString()}`);
}

export function fetchProfiles() {
  return fetchJson('/profiles');
}

export function submitConvert(config) {
  return postForm('/convert', { request: JSON.stringify(config) });
}

export async function fetchEffectPreview(config, signal) {
  const body = new URLSearchParams();
  body.set('request', JSON.stringify(config));
  const resp = await fetch('/preview-effect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal,
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(text.trim() || `Preview failed (${resp.status})`);
  }
  const blob = await resp.blob();
  return {
    blobUrl: URL.createObjectURL(blob),
    ms: parseInt(resp.headers.get('X-Preview-Ms') || '0', 10),
    frame: parseInt(resp.headers.get('X-Preview-Frame') || '0', 10),
    framesUsed: parseInt(resp.headers.get('X-Preview-Frames-Used') || '1', 10),
    cacheHits: parseInt(resp.headers.get('X-Preview-Cache-Hits') || '0', 10),
  };
}

export function fetchQueue() {
  return fetchJson('/queue');
}

export function postQueueOp(endpoint, id) {
  return postForm(endpoint, { id });
}

export function deleteJobFiles(id) {
  return postQueueOp('/queue-delete', id);
}

export function openerScriptUrl(os) {
  if (os === 'mac') {
    return '/opener/macos';
  }
  if (os === 'linux') {
    return '/opener/linux';
  }
  return '/opener/windows';
}

export function removeFinishedJobs() {
  return postForm('/queue-remove-finished');
}

export async function fetchBuildTimestamp() {
  const resp = await fetch('/build');
  if (!resp.ok) {
    return '';
  }
  return (await resp.text()).trim();
}

export function imageUrl(path, { thumb = false, index = null } = {}) {
  const qs = new URLSearchParams({ path: path || '' });
  if (thumb) {
    qs.set('thumb', 'true');
  }
  if (index !== null && index !== undefined) {
    qs.set('index', String(index));
  }
  return `/image?${qs.toString()}`;
}

export function logUrl(path, name, outputDir = '') {
  const qs = new URLSearchParams({
    path: path || '',
    name: name || '',
  });
  if (outputDir) {
    qs.set('dir', outputDir);
  }
  return `/log?${qs.toString()}`;
}
