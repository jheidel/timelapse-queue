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

export function fetchDirectory(path = '') {
  const qs = new URLSearchParams({ path: path || '' });
  return fetchJson(`/filebrowser?${qs.toString()}`);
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

export function fetchQueue() {
  return fetchJson('/queue');
}

export function postQueueOp(endpoint, id) {
  return postForm(endpoint, { id });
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

export function logUrl(path, name) {
  const qs = new URLSearchParams({
    path: path || '',
    name: name || '',
  });
  return `/log?${qs.toString()}`;
}
